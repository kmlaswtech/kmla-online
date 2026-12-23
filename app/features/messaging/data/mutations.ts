import { copyAttachments } from "~/features/messaging/data/files";
import { toReactions } from "~/features/messaging/data/queries";
import type {
  ConversationMessage,
  ConversationNotificationLevel,
  MessageAttachment,
} from "~/features/messaging/model/types";
import type { PostReaction } from "~/features/posts/model/types";
import { getSupabase } from "~/shared/supabase/client";

export interface SendMessageInput {
  conversationId: string;
  /** 클라이언트가 만든 UUID. 같은 값으로 다시 보내면 서버가 한 번만 저장한다. */
  id: string;
  body: string;
  replyToMessageId?: string;
  /** 본문 `m:n` 토큰이 부르는 사람의 공개 ID. n번 토큰이 `n - 1`번째다. */
  mentionPubIds?: string[];
}

/** 서버가 정한 전송 시각으로 초안을 확정한다. 본문 끝의 줄바꿈은 보내기 전에 화면이 이미 지운다. */
export async function sendMessage(
  input: SendMessageInput,
  draft: ConversationMessage,
): Promise<ConversationMessage> {
  const { data, error } = await getSupabase().rpc("send_message", {
    p_conversation_id: input.conversationId,
    p_message_id: input.id,
    p_body: input.body,
    p_reply_to_id: input.replyToMessageId,
    p_mention_pub_ids: input.mentionPubIds,
  });
  if (error) throw error;
  const saved = data?.[0];
  if (!saved) throw new Error("Message was not saved");

  return { ...draft, id: saved.id, body: input.body, sentAt: saved.sent_at };
}

/**
 * 읽음 위치를 이 메시지로 옮긴다. 서버는 앞으로만 옮기므로 순서가 뒤바뀐 요청도 안전하다. 옮겼는지
 * 돌려주며, 이미 그 메시지까지 읽었으면 false다.
 */
export async function markConversationRead(
  conversationId: string,
  messageId: string,
): Promise<boolean> {
  const { data, error } = await getSupabase().rpc("mark_conversation_read", {
    p_conversation_id: conversationId,
    p_message_id: messageId,
  });
  if (error) throw error;
  return data;
}

/** 대화방에서 본 버전의 공감 Push만 거둔다. */
export async function markMessageReactionsSeen(
  conversationId: string,
  messages: { id: string; changedAt: string }[],
): Promise<void> {
  const { error } = await getSupabase().rpc("mark_message_reactions_seen", {
    p_conversation_id: conversationId,
    p_message_ids: messages.map((message) => message.id),
    p_changed_ats: messages.map((message) => message.changedAt),
  });
  if (error) throw error;
}

/** 내 반응을 정하거나 지우고(`null`), 서버가 확정한 집계를 돌려준다. */
export async function setMessageReaction(
  message: ConversationMessage,
  reaction: PostReaction | null,
): Promise<Pick<ConversationMessage, "reactions" | "myReaction">> {
  const { data, error } = await getSupabase().rpc("set_message_reaction", {
    p_message_id: message.id,
    p_reaction: reaction ?? undefined,
  });
  if (error) throw error;
  const saved = data?.[0];
  if (!saved) throw new Error("Reaction was not saved");

  return {
    reactions: toReactions(saved.reactions),
    myReaction: saved.my_reaction,
  };
}

export async function setMessagePinned(
  messageId: string,
  pinned: boolean,
): Promise<Pick<ConversationMessage, "pinned">> {
  const { error } = await getSupabase().rpc("set_message_pinned", {
    p_message_id: messageId,
    p_pinned: pinned,
  });
  if (error) throw error;
  return { pinned };
}

/** 보낸 지 15분 안의 내 메시지를 고친다. 서버가 정한 고친 시각을 돌려준다. 멘션 대상은 `sendMessage`와 같다. */
export async function editMessage(
  messageId: string,
  body: string,
  mentionPubIds: string[] = [],
): Promise<Pick<ConversationMessage, "body" | "editedAt">> {
  const { data, error } = await getSupabase().rpc("edit_message", {
    p_message_id: messageId,
    p_body: body,
    p_mention_pub_ids: mentionPubIds,
  });
  if (error) throw error;
  return { body, editedAt: data };
}

/** 1:1 대화를 연다. 같은 사람과 이미 대화가 있으면 그 대화의 ID를 돌려준다. */
export async function openDirectConversation(
  profileId: string,
): Promise<string> {
  const { data, error } = await getSupabase().rpc("open_direct_conversation", {
    p_profile_id: Number(profileId),
  });
  if (error) throw error;
  return data;
}

/** 게시물 하나를 한 번에 보낼 수 있는 대화 수(기능 명세 §8.13). 대상마다 RPC가 나란히 나간다. */
export const SEND_TARGET_LIMIT = 10;

export type SendTarget =
  | { type: "conversation"; conversationId: string }
  /** 아직 1:1 대화가 없을 수 있는 사람. 보내기 직전에 대화를 연다. */
  | { type: "person"; profileId: string };

/**
 * 같은 본문을 여러 대화에 한 번씩 보낸다(기능 명세 §8.13). 사람은 1:1 대화로 바꾼 뒤 대화 ID로 겹침을
 * 없앤다 — 최근 대화와 검색에서 같은 사람을 함께 골라도 두 번 가지 않는다. 한 대상의 실패가 나머지를
 * 막지 않는다.
 *
 * `messageIds`는 대화별 메시지 ID를 다시 시도 사이에 기억한다. 저장은 됐는데 응답만 끊긴 대화에 같은
 * ID로 다시 보내면 서버가 한 번만 저장한다. 새 ID를 만들면 같은 링크가 두 번 간다.
 *
 * `attachments`가 있으면 대화마다 Storage 안에서 복사해 함께 보낸다.
 */
export async function sendToConversations(
  targets: readonly SendTarget[],
  body: string,
  messageIds = new Map<string, string>(),
  attachments: readonly MessageAttachment[] = [],
): Promise<{ sent: number; failed: number }> {
  if (targets.length > SEND_TARGET_LIMIT) {
    throw new Error(`Too many targets: ${targets.length}`);
  }
  const resolved = await Promise.allSettled(
    targets.map((target) =>
      target.type === "person"
        ? openDirectConversation(target.profileId)
        : Promise.resolve(target.conversationId),
    ),
  );
  const conversationIds = new Set<string>();
  let failed = 0;
  for (const result of resolved) {
    if (result.status === "fulfilled") conversationIds.add(result.value);
    else failed += 1;
  }

  const deliver = async (conversationId: string) => {
    const messageId = messageIds.get(conversationId) ?? crypto.randomUUID();
    messageIds.set(conversationId, messageId);
    if (attachments.length > 0) {
      await copyAttachments(conversationId, messageId, attachments);
    }
    const { data, error } = await getSupabase().rpc("send_message", {
      p_conversation_id: conversationId,
      p_message_id: messageId,
      p_body: body,
      // 방을 열지 않고 보낸다. 읽은 위치를 옮기면 그 방에 와 있던 안 읽은 메시지가 읽음이 된다.
      p_mark_read: false,
    });
    if (error) throw error;
    if (!data?.[0]) throw new Error("Message was not saved");
  };

  // 첨부는 대화마다 복사 요청이 여러 개라 대화를 하나씩 차례로 보낸다(`copyAttachments`).
  const sent: PromiseSettledResult<void>[] = [];
  if (attachments.length > 0) {
    for (const conversationId of conversationIds) {
      sent.push(
        await deliver(conversationId).then(
          (value) => ({ status: "fulfilled", value }) as const,
          (reason: unknown) => ({ status: "rejected", reason }) as const,
        ),
      );
    }
  } else {
    sent.push(...(await Promise.allSettled([...conversationIds].map(deliver))));
  }
  const sentCount = sent.filter(({ status }) => status === "fulfilled").length;
  return { sent: sentCount, failed: failed + sent.length - sentCount };
}

/** 그룹 대화를 만든다. 만든 사람은 자동으로 멤버가 된다. */
export async function createGroupConversation(
  name: string,
  profileIds: string[],
): Promise<string> {
  const { data, error } = await getSupabase().rpc("create_group_conversation", {
    p_name: name,
    p_profile_ids: profileIds.map(Number),
  });
  if (error) throw error;
  return data;
}

export async function addConversationMembers(
  conversationId: string,
  profileIds: string[],
): Promise<void> {
  const { error } = await getSupabase().rpc("add_conversation_members", {
    p_conversation_id: conversationId,
    p_profile_ids: profileIds.map(Number),
  });
  if (error) throw error;
}

export async function leaveConversation(conversationId: string): Promise<void> {
  const { error } = await getSupabase().rpc("leave_conversation", {
    p_conversation_id: conversationId,
  });
  if (error) throw error;
}

/** 그룹 대화를 모두에게서 지운다. 소유주만 할 수 있다. */
export async function deleteGroupConversation(
  conversationId: string,
): Promise<void> {
  const { error } = await getSupabase().rpc("delete_group_conversation", {
    p_conversation_id: conversationId,
  });
  if (error) throw error;
}

export async function renameConversation(
  conversationId: string,
  name: string,
): Promise<void> {
  const { error } = await getSupabase().rpc("rename_conversation", {
    p_conversation_id: conversationId,
    p_name: name,
  });
  if (error) throw error;
}

/** 그룹 대화 멤버의 별명을 정한다. 빈 값이면 지운다(기능 명세 §13.25). */
export async function setConversationNickname(
  conversationId: string,
  profileId: string,
  nickname: string,
): Promise<void> {
  const { error } = await getSupabase().rpc("set_conversation_nickname", {
    p_conversation_id: conversationId,
    p_profile_id: Number(profileId),
    p_nickname: nickname,
  });
  if (error) throw error;
}

/** 대화 알림 단계를 정한다. 끄면 직접 다시 켤 때까지 이 대화의 Push를 보내지 않는다. */
export async function setConversationNotificationLevel(
  conversationId: string,
  level: ConversationNotificationLevel,
): Promise<void> {
  const { error } = await getSupabase().rpc(
    "set_conversation_notification_level",
    { p_conversation_id: conversationId, p_level: level },
  );
  if (error) throw error;
}

/** 대화를 내 목록 맨 위에 고정하거나 푼다(기능 명세 §13.2). */
export async function setConversationPinned(
  conversationId: string,
  pinned: boolean,
): Promise<void> {
  const { error } = await getSupabase().rpc("set_conversation_pinned", {
    p_conversation_id: conversationId,
    p_pinned: pinned,
  });
  if (error) throw error;
}

/** 대화를 내 목록에서 숨기거나 다시 보인다. 숨겨도 그 뒤에 메시지가 오면 서버가 다시 보인다. */
export async function setConversationHidden(
  conversationId: string,
  hidden: boolean,
): Promise<void> {
  const { error } = await getSupabase().rpc("set_conversation_hidden", {
    p_conversation_id: conversationId,
    p_hidden: hidden,
  });
  if (error) throw error;
}

/** 내 메시지를 지운다. 하나라도 내 메시지가 아니면 아무것도 지우지 않는다. */
export async function deleteMessages(messageIds: string[]): Promise<void> {
  const { error } = await getSupabase().rpc("delete_messages", {
    p_message_ids: messageIds,
  });
  if (error) throw error;
}

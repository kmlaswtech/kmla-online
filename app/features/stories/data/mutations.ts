import type { PostReaction } from "~/features/posts/model/types";
import {
  openDirectConversation,
  sendToConversations,
} from "~/features/messaging/data/mutations";
import { storyReplyBody } from "~/features/stories/model/reply";
import type {
  StoryAudience,
  StoryBackground,
  StoryLayout,
} from "~/features/stories/model/story";
import { getSupabase } from "~/shared/supabase/client";
import type { Json } from "~/shared/supabase/database.types";

export async function createTextStory(input: {
  content: string;
  background: StoryBackground;
  linkUrl: string | null;
  layout: StoryLayout | null;
  audience: StoryAudience;
}): Promise<void> {
  const { error } = await getSupabase().rpc("create_text_story", {
    p_content: input.content,
    p_background: input.background,
    p_link_url: input.linkUrl ?? undefined,
    p_layout: (input.layout ?? undefined) as Json | undefined,
    p_audience: input.audience,
  });

  if (error) throw error;
}

export async function deleteMyStory(storyId: number): Promise<void> {
  const { error } = await getSupabase().rpc("delete_my_story", {
    p_story_id: storyId,
  });

  if (error) throw error;
}

/** 다른 사람의 스토리를 봤다고 남긴다. 작성자 본인이면 DB가 무시한다. */
export async function markStoryViewed(storyId: number): Promise<void> {
  const { error } = await getSupabase().rpc("mark_story_viewed", {
    p_story_id: storyId,
  });

  if (error) throw error;
}

/** 반응은 누를 때마다 하나씩 쌓인다. 한 스토리에 보낼 수 있는 수를 넘으면 `54000`을 던진다. */
export async function sendStoryReaction(
  storyId: number,
  reaction: PostReaction,
): Promise<void> {
  const { error } = await getSupabase().rpc("send_story_reaction", {
    p_story_id: storyId,
    p_reaction: reaction,
  });

  if (error) throw error;
}

/** 방을 열지 않고 보내므로 기존에 안 읽은 메시지는 읽음 처리하지 않는다. */
export async function sendStoryReply(input: {
  storyId: number;
  authorPubId: string;
  body: string;
  origin: string;
  messageId: string;
}): Promise<string> {
  const body = storyReplyBody(input.storyId, input.body, input.origin);
  if (!body) throw new Error("Invalid story reply");

  const { data, error } = await getSupabase().rpc("get_accepted_profile", {
    p_pub_id: input.authorPubId,
  });
  if (error) throw error;
  const author = data?.[0];
  if (!author) throw new Error("Story author unavailable");

  const conversationId = await openDirectConversation(String(author.id));
  const result = await sendToConversations(
    [{ type: "conversation", conversationId }],
    body,
    new Map([[conversationId, input.messageId]]),
  );
  if (result.sent !== 1) throw new Error("Story reply was not sent");
  return conversationId;
}

/** 올려 둘 수 있는 스토리 수나 한 스토리에 보낼 반응 수를 넘었을 때 DB가 던지는 코드. */
export function isStoryLimitError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "54000"
  );
}

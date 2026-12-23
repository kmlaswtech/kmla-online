import {
  countMessageGraphemes,
  MESSAGE_MAX_LENGTH,
} from "~/features/messaging/model/message-text";
import { inAppPath } from "~/shared/lib/in-app-link";

/** 링크까지 포함한 실제 메시지에 메신저의 글자 수 규칙을 적용한다. */
export function storyReplyBody(
  storyId: number,
  draft: string,
  origin: string,
): string | null {
  const text = draft.trim();
  if (!text) return null;

  const link = new URL(`/?story=${storyId}`, origin).toString();
  const body = `${text}\n\n${link}`;
  return countMessageGraphemes(body) <= MESSAGE_MAX_LENGTH ? body : null;
}

/** 전송된 스토리 답장의 마지막 독립 링크만 미리보기로 분리한다. 기존 메시지도 같은 형식이다. */
export function storyReplyOf(
  message: { body: string; deleted?: boolean; attachmentKind?: string | null },
  origin: string,
) {
  if (message.deleted || message.attachmentKind) return null;
  const { body } = message;
  const separator = body.lastIndexOf("\n\n");
  if (separator < 0) return null;
  const text = body.slice(0, separator).trim();
  const path = inAppPath(body.slice(separator + 2).trim(), origin);
  const match = path && /^\/\?story=([1-9]\d*)$/.exec(path);
  if (!text || !match) return null;

  const storyId = Number(match[1]);
  return Number.isSafeInteger(storyId) ? { storyId, path, text } : null;
}

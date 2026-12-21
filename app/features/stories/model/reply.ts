import {
  countMessageGraphemes,
  MESSAGE_MAX_LENGTH,
} from "~/features/messaging/model/message-text";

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

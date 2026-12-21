import { useQueryClient } from "@tanstack/react-query";
import { SendIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import {
  invalidateConversationList,
  messagingKeys,
} from "~/features/messaging/data/cache";
import { sendStoryReply } from "~/features/stories/data/mutations";
import type { StoryItem } from "~/features/stories/data/queries";
import { storyReplyBody } from "~/features/stories/model/reply";
import { randomUUID } from "~/shared/lib/random-uuid";
import { toast } from "~/shared/lib/toast";
import { Button } from "~/shared/ui/button";
import { Spinner } from "~/shared/ui/spinner";
import { Textarea } from "~/shared/ui/textarea";

export function StoryReplyComposer({
  story,
  onActiveChange,
  onFocusChange,
}: {
  story: StoryItem;
  onActiveChange: (active: boolean) => void;
  onFocusChange: (focused: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState("");
  const [focused, setFocused] = useState(false);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const composingRef = useRef(false);
  // 응답만 유실된 경우 같은 초안으로 다시 보내면 같은 UUID를 사용한다.
  const attempt = useRef<{ body: string; id: string } | null>(null);
  const body = draft.trim();
  const origin = window.location.origin;
  const valid = storyReplyBody(story.id, body, origin) !== null;
  const tooLong = Boolean(body) && !valid;
  const active = focused || Boolean(body) || sending;

  useLayoutEffect(() => {
    onActiveChange(active);
  }, [active, onActiveChange]);
  useLayoutEffect(
    () => () => {
      onActiveChange(false);
      onFocusChange(false);
    },
    [onActiveChange, onFocusChange],
  );

  async function send() {
    if (!valid || sendingRef.current) return;
    if (attempt.current?.body !== body) {
      attempt.current = { body, id: randomUUID() };
    }
    sendingRef.current = true;
    setSending(true);
    try {
      const conversationId = await sendStoryReply({
        storyId: story.id,
        authorPubId: story.pubId,
        body,
        origin,
        messageId: attempt.current.id,
      });
      void invalidateConversationList(queryClient);
      void queryClient.invalidateQueries({
        queryKey: messagingKeys.messages(conversationId),
      });
      attempt.current = null;
      setDraft("");
      inputRef.current?.blur();
      setFocused(false);
      toast.success("답장을 보냈습니다.");
    } catch {
      toast.error("답장을 보내지 못했습니다.");
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  return (
    <form
      className="pointer-events-auto flex min-w-0 flex-1 flex-col gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <div className="flex min-w-0 items-center gap-1">
        <Textarea
          ref={inputRef}
          name="story-reply"
          aria-label="스토리 답장"
          placeholder="답장 보내기"
          value={draft}
          rows={1}
          autoComplete="off"
          enterKeyHint="send"
          aria-invalid={tooLong || undefined}
          readOnly={sending}
          onFocus={() => {
            setFocused(true);
            onFocusChange(true);
          }}
          onBlur={() => {
            setFocused(false);
            onFocusChange(false);
          }}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
          }}
          onKeyDown={(event) => {
            if (
              event.key !== "Enter" ||
              event.shiftKey ||
              event.ctrlKey ||
              event.altKey ||
              event.metaKey ||
              composingRef.current ||
              event.nativeEvent.isComposing ||
              event.keyCode === 229
            )
              return;
            event.preventDefault();
            void send();
          }}
          className="max-h-24 min-h-11 min-w-0 flex-1 resize-none rounded-[1.4rem] border-white/60 bg-black/35 px-3 py-2.5 text-base leading-5 text-white shadow-none select-text placeholder:text-white/75 focus-visible:border-white focus-visible:ring-white/40 sm:px-4 dark:bg-black/35"
        />
        <Button
          type="submit"
          variant="ghost"
          size="icon-lg"
          aria-label="답장 보내기"
          className="size-11 shrink-0 self-end rounded-full text-white hover:bg-white/15 hover:text-white focus-visible:ring-white/60"
          hidden={!active}
          disabled={!valid || sending}
        >
          {sending ? <Spinner /> : <SendIcon className="size-5" aria-hidden />}
        </Button>
      </div>
      {tooLong && (
        <p role="alert" className="px-2 text-xs text-white">
          답장이 너무 길어요.
        </p>
      )}
    </form>
  );
}

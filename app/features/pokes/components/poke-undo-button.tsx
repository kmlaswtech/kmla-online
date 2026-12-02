import type { Ref } from "react";

import { usePokeUndo } from "~/features/pokes/hooks/use-poke-undo";
import { Button } from "~/shared/ui/button";

/**
 * 보내기 전에는 되돌릴 수 있고, 보낸 뒤에는 상대의 되찌르기를 기다린다. 보내는 중에도 `찔렀어요`로 둔다.
 * 그러지 않으면 `되돌리기`와 `찔렀어요` 사이에 `콕 찌르기`가 잠깐 비친다.
 */
function pokeButtonLabel(pending: boolean, sent: boolean, strong: boolean) {
  if (pending) return "되돌리기";
  if (!sent) return "콕 찌르기";
  return strong ? "푹 찔렀어요" : "콕 찔렀어요";
}

/**
 * 프로필과 콕 찌르기 화면이 함께 쓰는 찌르기 버튼. 누르면 0.7초 동안 `되돌리기`가 되고, 그동안은 상태를 읽는 중이거나
 * 이미 기다리는 중이어도 되돌릴 수 있도록 누를 수 있다. `labelRef`는 성공 모션을 줄 글자다.
 */
export function PokeUndoButton({
  send,
  busy,
  waiting,
  strong,
  labelRef,
  className,
}: {
  send: () => void;
  busy: boolean;
  waiting: boolean;
  /** 내가 방금 푹 찔렀다. 서버 상태에는 없어 부르는 쪽이 찌른 결과로 기억한다. */
  strong: boolean;
  labelRef: Ref<HTMLSpanElement>;
  className?: string;
}) {
  const undoable = usePokeUndo(send);
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      className={className}
      disabled={!undoable.pending && (busy || waiting)}
      onClick={undoable.pending ? undoable.undo : undoable.start}
    >
      <span ref={labelRef} className="inline-block">
        {pokeButtonLabel(undoable.pending, busy || waiting, strong)}
      </span>
    </Button>
  );
}

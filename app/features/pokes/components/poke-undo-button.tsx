import { useEffect } from "react";

import { usePokeJab } from "~/features/pokes/hooks/use-poke-jab";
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
 * 이미 기다리는 중이어도 되돌릴 수 있도록 누를 수 있다. 글자는 누른 순간 콕콕 찌르는 모션으로 반응한다.
 * 0.7초 뒤 보낼 때 움직이면 손에서 반응이 늦고, 글자가 `찔렀어요`로 바뀌는 순간과 겹쳐 무엇이 일어났는지
 * 흐려진다.
 */
export function PokeUndoButton({
  send,
  busy,
  waiting,
  strong,
  className,
  onPendingChange,
}: {
  send: () => void;
  busy: boolean;
  waiting: boolean;
  /** 내가 방금 푹 찔렀다. 서버 상태에는 없어 부르는 쪽이 찌른 결과로 기억한다. */
  strong: boolean;
  className?: string;
  /** `되돌리기`로 기다리는 중인지 알린다. 부르는 쪽이 찌른 결과를 미리 보여 줄 때 쓴다. state setter처럼 바뀌지 않는 함수를 넘긴다. */
  onPendingChange?: (pending: boolean) => void;
}) {
  const undoable = usePokeUndo(send);
  useEffect(() => {
    onPendingChange?.(undoable.pending);
  }, [undoable.pending, onPendingChange]);
  const [labelRef, jab] = usePokeJab<HTMLSpanElement>();
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      className={className}
      disabled={!undoable.pending && (busy || waiting)}
      onClick={() => {
        if (undoable.pending) {
          undoable.undo();
          return;
        }
        undoable.start();
        jab();
      }}
    >
      <span ref={labelRef} className="inline-block">
        {pokeButtonLabel(undoable.pending, busy || waiting, strong)}
      </span>
    </Button>
  );
}

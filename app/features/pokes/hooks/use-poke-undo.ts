import { useCallback, useEffect, useRef, useState } from "react";

/** 누른 뒤 실제로 찌르기 전에 되돌릴 수 있는 시간. */
export const POKE_UNDO_MS = 1000;

/**
 * 찌르기를 잠깐 미뤄 되돌릴 틈을 준다. 찌르면 상대에게 알림과 Push가 바로 가서 거둘 수 없으므로, 서버에서
 * 취소하지 않고 보내기 전에 기다린다. 기다리는 동안 버튼이 `되돌리기`가 된다.
 * 기다리는 중에 화면을 떠나면 되돌리지 않은 것으로 보고 바로 보낸다. 결과를 받을 화면이 없으므로
 * `sendOnLeave`는 결과를 버리는 경로다.
 */
export function usePokeUndo({
  send,
  sendOnLeave,
}: {
  send: () => void;
  sendOnLeave: () => void;
}) {
  const [pending, setPending] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ send, sendOnLeave });
  useEffect(() => {
    latest.current = { send, sendOnLeave };
  });

  const start = useCallback(() => {
    if (timer.current !== null) return;
    setPending(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      setPending(false);
      latest.current.send();
    }, POKE_UNDO_MS);
  }, []);

  const undo = useCallback(() => {
    if (timer.current === null) return;
    clearTimeout(timer.current);
    timer.current = null;
    setPending(false);
  }, []);

  useEffect(
    () => () => {
      if (timer.current === null) return;
      clearTimeout(timer.current);
      timer.current = null;
      latest.current.sendOnLeave();
    },
    [],
  );

  return { pending, start, undo };
}

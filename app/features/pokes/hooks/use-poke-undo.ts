import { useCallback, useEffect, useRef, useState } from "react";

/** 누른 뒤 실제로 찌르기 전에 되돌릴 수 있는 시간. */
export const POKE_UNDO_MS = 700;

/**
 * 찌르기를 잠깐 미뤄 되돌릴 틈을 준다. 찌르면 상대에게 알림과 Push가 바로 가서 거둘 수 없으므로, 서버에서
 * 취소하지 않고 보내기 전에 기다린다. 기다리는 동안 버튼이 `되돌리기`가 된다.
 * 기다리는 중에 앱 안에서 화면을 떠나거나 행이 다시 그려져 버튼이 사라지면 되돌리지 않은 것으로 보고 바로
 * 보낸다. `send`는 버튼이 사라진 뒤에도 캐시나 라우터를 고칠 수 있어야 한다. 탭을 닫으면 보내지 않는다.
 */
export function usePokeUndo(send: () => void) {
  const [pending, setPending] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(send);
  useEffect(() => {
    latest.current = send;
  });

  const start = useCallback(() => {
    if (timer.current !== null) return;
    setPending(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      // 보내기를 먼저 시작해 버튼이 `보내는 중`이 된 뒤에 기다림을 끝낸다. 순서가 바뀌면 `콕 찌르기`가 비친다.
      latest.current();
      setPending(false);
    }, POKE_UNDO_MS);
  }, []);

  // 기다리던 찌르기를 거두고, 기다리던 것이 있었는지 알린다.
  const cancel = useCallback(() => {
    if (timer.current === null) return false;
    clearTimeout(timer.current);
    timer.current = null;
    return true;
  }, []);

  const undo = useCallback(() => {
    if (cancel()) setPending(false);
  }, [cancel]);

  useEffect(
    () => () => {
      if (cancel()) latest.current();
    },
    [cancel],
  );

  return { pending, start, undo };
}

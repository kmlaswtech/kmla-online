/**
 * 사용자가 지금 이 창 앞에 있는가. 창이 보이고 포커스가 있어도 자리를 비웠을 수 있어, 마지막 조작이
 * 얼마 전이었는지도 본다. 메시지 읽음처럼 "사용자가 실제로 봤다"가 다른 기기의 알림을 막는 판단에 쓴다.
 */

/**
 * 조작이 이만큼 없으면 자리를 비운 것으로 본다. 짧으면 답을 기다리며 화면만 보는 사람의 대화가 읽지 않음으로
 * 남아 보고 있는 화면 위로 알림이 온다. 길면 자리를 비운 PC가 그동안의 메시지를 읽은 것으로 만든다.
 * 휴대폰은 그 전에 화면이 꺼져 창이 가려지므로 이 값은 주로 PC에서 뜻이 있다.
 */
const IDLE_AFTER_MS = 10 * 60 * 1000;

// `scroll`은 듣지 않는다. 새 메시지가 와서 화면이 저절로 내려가도 나기 때문이다.
const ACTIVITY_EVENTS = [
  "pointerdown",
  "keydown",
  "wheel",
  "touchstart",
] as const;

let lastActivityAt = 0;
let watching = false;
const listeners = new Set<() => void>();

function signal(): void {
  lastActivityAt = Date.now();
  for (const listener of listeners) listener();
}

let lastPointer: { x: number; y: number } | null = null;

/** 포인터가 실제로 움직였을 때만 조작이다. 멈춘 포인터 밑의 화면이 바뀌어도 브라우저가 이동 이벤트를 낼 수 있다. */
function onPointerMove(event: PointerEvent): void {
  const moved =
    lastPointer?.x !== event.screenX || lastPointer.y !== event.screenY;
  lastPointer = { x: event.screenX, y: event.screenY };
  if (moved) signal();
}

/** 감시를 시작하는 순간을 마지막 조작으로 친다. 화면을 열려고 방금 누른 조작은 감시 전이라 놓쳤다. */
function watch(): void {
  if (watching) return;
  watching = true;
  lastActivityAt = Date.now();
  for (const type of ACTIVITY_EVENTS) {
    window.addEventListener(type, signal, { capture: true, passive: true });
  }
  window.addEventListener("pointermove", onPointerMove, {
    capture: true,
    passive: true,
  });
  // 창으로 돌아온 것도 조작이다. 키보드로 창을 바꾸면 포인터 이벤트 없이 포커스만 온다.
  window.addEventListener("focus", signal);
  document.addEventListener("visibilitychange", signal);
}

export function isUserPresent(): boolean {
  watch();
  return (
    document.visibilityState === "visible" &&
    document.hasFocus() &&
    Date.now() - lastActivityAt < IDLE_AFTER_MS
  );
}

/**
 * 사용자가 돌아왔을 수 있는 순간(조작, 포커스, 화면 복귀)마다 `listener`를 부른다. 포인터 이동마다
 * 불리므로 `listener`는 할 일이 없으면 바로 돌아와야 한다.
 */
export function onUserPresenceSignal(listener: () => void): () => void {
  watch();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

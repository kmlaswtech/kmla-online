import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useStaleChunkRecovery } from "~/shared/hooks/use-stale-chunk-recovery";

/** Vite가 지연 import 실패에서 내보내는 것과 같은 모양의 이벤트. */
function firePreloadError(): Event {
  const event = new Event("vite:preloadError", { cancelable: true });
  window.dispatchEvent(event);
  return event;
}

describe("useStaleChunkRecovery", () => {
  beforeEach(() => {
    vi.stubEnv("PROD", true);
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    sessionStorage.clear();
  });

  it("사라진 청크를 만나면 오류를 막고 새로고침한다", () => {
    const reload = vi.fn();
    renderHook(() => useStaleChunkRecovery(reload));

    const event = firePreloadError();

    expect(event.defaultPrevented).toBe(true);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("연결이 끊긴 상태에서는 지연 import가 실패해도 페이지를 새로고침하지 않는다", () => {
    const reload = vi.fn();
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      renderHook(() => useStaleChunkRecovery(reload));

      const event = firePreloadError();

      expect(event.defaultPrevented).toBe(false);
      expect(reload).not.toHaveBeenCalled();
    } finally {
      online.mockRestore();
    }
  });

  it("되살린 직후 또 실패하면 손을 떼고 오류를 흘려보낸다", () => {
    const { unmount } = renderHook(() => useStaleChunkRecovery(vi.fn()));
    firePreloadError();
    unmount();

    // 새로고침으로 페이지가 다시 뜬 상황. 훅은 새로 마운트되지만 표시는 세션에 남는다.
    const reloadAgain = vi.fn();
    renderHook(() => useStaleChunkRecovery(reloadAgain));
    const event = firePreloadError();

    expect(event.defaultPrevented).toBe(false);
    expect(reloadAgain).not.toHaveBeenCalled();
  });

  it("페이지를 떠나면서 취소된 import로는 새로고침하지 않는다", () => {
    const reload = vi.fn();
    renderHook(() => useStaleChunkRecovery(reload));

    window.dispatchEvent(new Event("beforeunload"));
    const event = firePreloadError();

    expect(event.defaultPrevented).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("나가기 확인 창이 오래 떠 있다가 이동해도 새로고침하지 않는다", () => {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    const reload = vi.fn();
    renderHook(() => useStaleChunkRecovery(reload));

    window.dispatchEvent(new Event("beforeunload"));
    vi.advanceTimersByTime(60_000);
    const event = firePreloadError();

    expect(event.defaultPrevented).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it.each(["pointerdown", "keydown"])(
    "페이지에 남아 다시 조작하면(%s) 이후에 사라진 청크는 되살린다",
    (interaction) => {
      const reload = vi.fn();
      renderHook(() => useStaleChunkRecovery(reload));

      window.dispatchEvent(new Event("beforeunload"));
      document.body.dispatchEvent(new Event(interaction, { bubbles: true }));
      const event = firePreloadError();

      expect(event.defaultPrevented).toBe(true);
      expect(reload).toHaveBeenCalledOnce();
    },
  );

  it("개발 모드에서는 오류를 그대로 둔다", () => {
    vi.stubEnv("PROD", false);
    const reload = vi.fn();
    renderHook(() => useStaleChunkRecovery(reload));

    const event = firePreloadError();

    expect(event.defaultPrevented).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("언마운트한 뒤에는 듣지 않는다", () => {
    const reload = vi.fn();
    const { unmount } = renderHook(() => useStaleChunkRecovery(reload));

    unmount();
    firePreloadError();

    expect(reload).not.toHaveBeenCalled();
  });
});

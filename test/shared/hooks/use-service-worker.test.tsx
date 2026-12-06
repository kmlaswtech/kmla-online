import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetAppUpdateForTests,
  useAppUpdate,
  useServiceWorker,
} from "~/shared/hooks/use-service-worker";

interface WorkboxEvent {
  isUpdate?: boolean;
  sw?: object;
  wasWaitingBeforeRegister?: boolean;
}
type EventListener = (event: WorkboxEvent) => void;

const workboxMock = vi.hoisted(() => ({
  instances: [] as {
    listeners: Map<string, EventListener[]>;
    messageSkipWaiting: () => void;
    options: RegistrationOptions;
    update: () => Promise<void>;
  }[],
}));

vi.mock("workbox-window", () => ({
  Workbox: class {
    listeners = new Map<string, EventListener[]>();
    messageSkipWaiting = vi.fn();
    options: RegistrationOptions;

    constructor(_scriptUrl: string, options: RegistrationOptions) {
      this.options = options;
      workboxMock.instances.push(this);
    }

    addEventListener(type: string, listener: EventListener) {
      const listeners = this.listeners.get(type) ?? [];
      listeners.push(listener);
      this.listeners.set(type, listeners);
    }

    register = vi.fn(() => Promise.resolve(undefined));
    update = vi.fn(() => Promise.resolve());
  },
}));

const serviceWorkerDescriptor = Object.getOwnPropertyDescriptor(
  navigator,
  "serviceWorker",
);

/** 훅이 `Date.now()`로 쓰로틀을 재기 때문에 시계를 고정해 두고 앞으로 감는다. */
const STARTED_AT = 1_800_000_000_000;
const PAST_THROTTLE_MS = 6 * 60 * 1000;

/** 훅의 `APPLY_UPDATE_TIMEOUT_MS`와 같은 값. 바뀌면 이쪽도 따라와야 한다. */
const APPLY_UPDATE_TIMEOUT_MS = 3000;

async function setupHook() {
  const reload = vi.fn();
  const view = renderHook(() => useServiceWorker(reload));

  await waitFor(() => expect(workboxMock.instances).toHaveLength(1));

  const workbox = workboxMock.instances[0];
  if (!workbox) throw new Error("Workbox was not created");

  // 업데이트 확인 리스너는 `register()`가 끝난 뒤에 붙는다. 매크로태스크를 한 번
  // 흘려보내 그 지점을 지나게 한다. 여기서 바뀌는 상태는 없어 act가 필요 없다.
  await new Promise((resolve) => setTimeout(resolve, 0));

  const emit = (type: string, event: WorkboxEvent = {}) => {
    act(() => {
      for (const listener of workbox.listeners.get(type) ?? []) listener(event);
    });
  };

  return { ...view, emit, reload, workbox };
}

describe("useServiceWorker", () => {
  beforeEach(() => {
    resetAppUpdateForTests();
    workboxMock.instances.length = 0;
    vi.stubEnv("PROD", true);
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {},
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    Reflect.deleteProperty(document, "visibilityState");
    if (serviceWorkerDescriptor) {
      Object.defineProperty(
        navigator,
        "serviceWorker",
        serviceWorkerDescriptor,
      );
    } else {
      Reflect.deleteProperty(navigator, "serviceWorker");
    }
  });

  it("사람이 누른 확인은 쓰로틀 없이 서버에 묻고 결과를 알려 준다", async () => {
    const { workbox } = await setupHook();
    const getRegistration = vi.fn().mockResolvedValue({ waiting: null });
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { getRegistration },
    });
    const { result: shared } = renderHook(() => useAppUpdate());
    const check = shared.current.checkForUpdate;
    if (!check) throw new Error("checkForUpdate was not published");

    // 방금 등록했으니 자동 확인이라면 쓰로틀에 걸린다.
    await expect(check()).resolves.toBe("latest");
    expect(workbox.update).toHaveBeenCalledOnce();

    getRegistration.mockResolvedValue({ installing: {} });
    await expect(check()).resolves.toBe("found");

    // 이미 받고 있는 빌드가 있으면 서버에 다시 묻지 않는다.
    expect(workbox.update).toHaveBeenCalledOnce();

    getRegistration.mockResolvedValue({ waiting: null });
    vi.mocked(workbox.update).mockRejectedValueOnce(new Error("offline"));
    await expect(check()).resolves.toBe("failed");
  });

  it("서버가 답하지 않으면 확인을 끝없이 기다리지 않는다", async () => {
    const { workbox } = await setupHook();
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { getRegistration: vi.fn().mockResolvedValue({ waiting: null }) },
    });
    const { result: shared } = renderHook(() => useAppUpdate());
    const check = shared.current.checkForUpdate;
    if (!check) throw new Error("checkForUpdate was not published");
    vi.mocked(workbox.update).mockReturnValueOnce(new Promise(() => undefined));

    vi.useFakeTimers();
    const pending = check();
    await vi.advanceTimersByTimeAsync(15_000);

    await expect(pending).resolves.toBe("failed");
  });

  it("다른 화면이 같은 업데이트 상태와 적용 동작을 본다", async () => {
    const { emit, workbox } = await setupHook();
    const { result: shared } = renderHook(() => useAppUpdate());

    emit("waiting", { isUpdate: true });
    expect(shared.current.updateReady).toBe(true);

    act(() => shared.current.applyUpdate());
    expect(workbox.messageSkipWaiting).toHaveBeenCalledOnce();
    expect(shared.current.applyingUpdate).toBe(true);
  });

  it("첫 설치를 마치는 워커가 등록 직후 대기 중으로 보여도 새 버전으로 알리지 않는다", async () => {
    // Firefox는 설치 중에 다른 문서가 부른 `register()`를 설치가 끝날 때까지 미룬다. 그래서 첫 워커가
    // 활성화되기 직전 대기 자리에 잠깐 있을 때 workbox가 그 워커를 "이미 대기 중"으로 알린다.
    const { emit, result } = await setupHook();
    const firstWorker = {};
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        getRegistration: vi
          .fn()
          .mockResolvedValue({ active: firstWorker, waiting: null }),
      },
    });

    emit("waiting", { sw: firstWorker, wasWaitingBeforeRegister: true });
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

    expect(result.current.updateReady).toBe(false);
  });

  it("옛 워커가 활성인 채 등록 전부터 대기 중인 새 빌드는 알린다", async () => {
    const { emit, result } = await setupHook();
    const newWorker = {};
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        getRegistration: vi
          .fn()
          .mockResolvedValue({ active: {}, waiting: newWorker }),
      },
    });

    emit("waiting", { sw: newWorker, wasWaitingBeforeRegister: true });

    await waitFor(() => expect(result.current.updateReady).toBe(true));
  });

  it("첫 설치에서 현재 페이지를 새로고침하지 않는다", async () => {
    const { emit, reload, workbox } = await setupHook();

    expect(workbox.options).toEqual({ scope: "/", updateViaCache: "none" });

    emit("controlling", { isUpdate: false });

    expect(reload).not.toHaveBeenCalled();
  });

  it("현재 탭이 수락한 업데이트가 제어권을 얻은 뒤 새로고침한다", async () => {
    const { emit, reload, result, workbox } = await setupHook();

    emit("waiting", { isUpdate: true });
    act(() => result.current.applyUpdate());

    expect(workbox.messageSkipWaiting).toHaveBeenCalledOnce();
    expect(result.current.applyingUpdate).toBe(true);
    expect(reload).not.toHaveBeenCalled();

    emit("controlling", { isUpdate: true });
    expect(reload).toHaveBeenCalledOnce();
  });

  it("다른 탭이 적용한 업데이트는 사용자 수락 전까지 새로고침하지 않는다", async () => {
    const { emit, reload, result, workbox } = await setupHook();

    emit("controlling", { isUpdate: true });

    expect(result.current.updateReady).toBe(true);
    expect(result.current.updateAppliedElsewhere).toBe(true);
    expect(reload).not.toHaveBeenCalled();

    act(() => result.current.applyUpdate());

    expect(reload).toHaveBeenCalledOnce();
    expect(workbox.messageSkipWaiting).not.toHaveBeenCalled();
  });

  it("외부 적용 뒤 새 업데이트가 대기하면 최신 SW를 적용한다", async () => {
    const { emit, reload, result, workbox } = await setupHook();

    emit("controlling", { isUpdate: true });
    emit("waiting", { isUpdate: true });

    expect(result.current.updateAppliedElsewhere).toBe(false);
    act(() => result.current.applyUpdate());

    expect(workbox.messageSkipWaiting).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
  });

  it("대기 워커가 사라졌는데 제어권 소식이 없으면 새로고침으로 빠져나온다", async () => {
    const { emit, reload, result } = await setupHook();
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { getRegistration: vi.fn().mockResolvedValue({ waiting: null }) },
    });

    emit("waiting", { isUpdate: true });

    vi.useFakeTimers();
    act(() => result.current.applyUpdate());
    expect(reload).not.toHaveBeenCalled();

    await act(() => vi.advanceTimersByTimeAsync(APPLY_UPDATE_TIMEOUT_MS));

    expect(reload).toHaveBeenCalledOnce();
  });

  it("옛 워커가 활성화를 미루는 동안에는 새로고침하지 않고 다시 요청한다", async () => {
    const { emit, reload, result, workbox } = await setupHook();
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { getRegistration: vi.fn().mockResolvedValue({ waiting: {} }) },
    });

    emit("waiting", { isUpdate: true });

    vi.useFakeTimers();
    act(() => result.current.applyUpdate());
    await act(() => vi.advanceTimersByTimeAsync(APPLY_UPDATE_TIMEOUT_MS * 3));

    expect(reload).not.toHaveBeenCalled();
    expect(workbox.messageSkipWaiting).toHaveBeenCalledTimes(4);
    expect(result.current.applyingUpdate).toBe(true);

    emit("controlling", { isUpdate: true });
    expect(reload).toHaveBeenCalledOnce();
  });

  it("적용할 때 이 페이지의 동영상이 붙잡은 응답을 닫는다", async () => {
    const { emit, result } = await setupHook();
    const video = document.createElement("video");
    video.setAttribute("src", "/clip.mp4");
    const load = vi.fn();
    video.pause = vi.fn();
    video.load = load;
    document.body.append(video);

    emit("waiting", { isUpdate: true });
    act(() => result.current.applyUpdate());

    expect(video).not.toHaveAttribute("src");
    expect(load).toHaveBeenCalledOnce();
    video.remove();
  });

  it("제때 적용되면 예비 새로고침을 취소한다", async () => {
    const { emit, reload, result } = await setupHook();

    emit("waiting", { isUpdate: true });

    vi.useFakeTimers();
    act(() => result.current.applyUpdate());
    emit("controlling", { isUpdate: true });

    expect(reload).toHaveBeenCalledOnce();

    act(() => void vi.advanceTimersByTime(APPLY_UPDATE_TIMEOUT_MS * 2));

    expect(reload).toHaveBeenCalledOnce();
  });

  it("탭이 다시 보이면 새 빌드가 나왔는지 확인한다", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(STARTED_AT);
    const { workbox } = await setupHook();

    // 등록이 방금 sw.js를 받아왔으므로 곧바로 돌아온 탭은 다시 묻지 않는다.
    document.dispatchEvent(new Event("visibilitychange"));
    expect(workbox.update).not.toHaveBeenCalled();

    now.mockReturnValue(STARTED_AT + PAST_THROTTLE_MS);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(workbox.update).toHaveBeenCalledOnce();

    // 앱을 짧게 오가는 동안 확인이 매번 나가지는 않는다.
    document.dispatchEvent(new Event("visibilitychange"));
    expect(workbox.update).toHaveBeenCalledOnce();
  });

  it("숨어 있는 탭에서는 확인하지 않는다", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(STARTED_AT);
    const { workbox } = await setupHook();

    now.mockReturnValue(STARTED_AT + PAST_THROTTLE_MS);
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));

    expect(workbox.update).not.toHaveBeenCalled();
  });

  it("언마운트한 뒤에는 확인을 멈춘다", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(STARTED_AT);
    const { unmount, workbox } = await setupHook();

    unmount();
    now.mockReturnValue(STARTED_AT + PAST_THROTTLE_MS);
    document.dispatchEvent(new Event("visibilitychange"));

    expect(workbox.update).not.toHaveBeenCalled();
  });
});

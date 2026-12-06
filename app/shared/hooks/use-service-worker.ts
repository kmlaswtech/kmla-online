import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Workbox } from "workbox-window";

const reloadPage = () => window.location.reload();
const APPLY_UPDATE_TIMEOUT_MS = 3000;
const UPDATE_CHECK_TIMEOUT_MS = 15_000;
const UPDATE_POLL_INTERVAL_MS = 60 * 60 * 1000;
const UPDATE_CHECK_THROTTLE_MS = 5 * 60 * 1000;

/** 수동 확인의 결과. `found`는 새 빌드를 받는 중이라 곧 `updateReady`가 된다. */
export type UpdateCheckResult = "latest" | "found" | "failed";

export interface AppUpdateState {
  updateReady: boolean;
  applyingUpdate: boolean;
  updateAppliedElsewhere: boolean;
  /** 서비스 워커가 없으면(개발 서버, 미지원 브라우저) null이다. */
  checkForUpdate: (() => Promise<UpdateCheckResult>) | null;
  applyUpdate: () => void;
}

/**
 * 워커는 루트의 `useServiceWorker` 하나가 소유한다. 설정 화면의 버전 카드가 같은 상태를
 * 읽고 같은 확인·적용을 부르도록 그 훅이 여기에 내놓는다. 두 번째 Workbox를 만들면 이벤트가 갈라진다.
 */
const INITIAL_APP_UPDATE: AppUpdateState = {
  updateReady: false,
  applyingUpdate: false,
  updateAppliedElsewhere: false,
  checkForUpdate: null,
  applyUpdate: () => undefined,
};
let appUpdate = INITIAL_APP_UPDATE;
const appUpdateListeners = new Set<() => void>();

function publishAppUpdate(next: Partial<AppUpdateState>) {
  appUpdate = { ...appUpdate, ...next };
  appUpdateListeners.forEach((listener) => listener());
}

function subscribeAppUpdate(listener: () => void) {
  appUpdateListeners.add(listener);
  return () => appUpdateListeners.delete(listener);
}

/** 루트의 `useServiceWorker`가 내놓은 업데이트 상태와 동작. */
export function useAppUpdate(): AppUpdateState {
  return useSyncExternalStore(
    subscribeAppUpdate,
    () => appUpdate,
    () => INITIAL_APP_UPDATE,
  );
}

export function resetAppUpdateForTests(): void {
  appUpdate = INITIAL_APP_UPDATE;
}

/**
 * 이 페이지의 동영상·오디오가 붙잡고 있는 응답을 닫는다. 재생 중이거나 멈춰 둔 미디어의 응답은 페이지가
 * 살아 있는 동안 끝나지 않고, 옛 워커는 그런 응답을 쥐고 있는 한 새 워커에 자리를 내주지 않는다.
 * 곧 새로고침할 화면이라 미디어가 비어도 된다. 요소 자체는 React의 것이므로 지우지 않는다.
 */
function releaseMediaResponses(): void {
  for (const media of document.querySelectorAll<HTMLMediaElement>(
    "video, audio",
  )) {
    try {
      media.pause();
      media.removeAttribute("src");
      for (const source of media.querySelectorAll("source")) {
        source.removeAttribute("src");
      }
      media.load();
    } catch {
      // 한 요소가 실패해도 나머지는 닫는다.
    }
  }
}

async function hasPendingWorker(): Promise<boolean> {
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    return Boolean(registration?.installing ?? registration?.waiting);
  } catch {
    return false;
  }
}

/**
 * Registers the Workbox service worker that `scripts/build-sw.mjs` emits.
 *
 * We drive `workbox-window` directly instead of the `virtual:pwa-register`
 * module so this hook resolves under Vitest, where no PWA Vite plugin is
 * loaded. `workbox-window` is imported statically: as a lazy chunk it loads on
 * every document, and leaving the page meanwhile cancels it, which
 * `useStaleChunkRecovery` can mistake for a missing chunk (#494).
 *
 * The generated SW runs with `skipWaiting: false`, so a new build sits in the
 * `waiting` state until the user accepts — no reload is ever forced mid-scroll.
 */
export function useServiceWorker(reload = reloadPage) {
  const [updateReady, setUpdateReady] = useState(false);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const [updateAppliedElsewhere, setUpdateAppliedElsewhere] = useState(false);
  const wbRef = useRef<Workbox | null>(null);
  const applyTimeoutRef = useRef<number | null>(null);
  const updateAcceptedRef = useRef(false);
  const updateAppliedElsewhereRef = useRef(false);

  const clearApplyTimeout = useCallback(() => {
    if (applyTimeoutRef.current === null) return;
    window.clearTimeout(applyTimeoutRef.current);
    applyTimeoutRef.current = null;
  }, []);

  useEffect(() => {
    if (!import.meta.env.PROD) return;
    if (!("serviceWorker" in navigator)) return;

    let cancelled = false;
    let stopUpdateChecks: (() => void) | null = null;

    void (async () => {
      const wb = new Workbox("/sw.js", {
        scope: "/",
        // Always revalidate imported Push handlers as part of an SW update.
        updateViaCache: "none",
      });
      wbRef.current = wb;

      const announceWaiting = () => {
        clearApplyTimeout();
        updateAcceptedRef.current = false;
        updateAppliedElsewhereRef.current = false;
        setApplyingUpdate(false);
        setUpdateAppliedElsewhere(false);
        setUpdateReady(true);
      };
      wb.addEventListener("waiting", (event) => {
        if (!event.wasWaitingBeforeRegister) {
          announceWaiting();
          return;
        }
        // Firefox는 설치 중에 다른 문서가 부른 `register()`를 설치가 끝날 때까지 미룬다. 그 순간 첫 워커가
        // 활성화되기 직전 대기 자리에 잠깐 있어 workbox가 이를 대기 중인 업데이트로 알린다. 업데이트라면
        // 그 워커와 다른 옛 워커가 활성 상태이므로, 그때만 새 버전으로 알린다.
        void navigator.serviceWorker.getRegistration().then(
          (registration) => {
            if (cancelled) return;
            const active = registration?.active;
            if (active && active !== event.sw) announceWaiting();
          },
          () => {
            // 등록을 읽지 못하면 첫 설치와 구분할 수 없다. 진짜 업데이트라면 다음 문서가 등록할 때 다시 대기 중으로 알려진다.
          },
        );
      });
      wb.addEventListener("controlling", (event) => {
        // Only updates that this tab accepted may interrupt the current page
        // automatically. 수락은 대기 워커가 있어야 하므로 첫 설치와 겹치지 않는다. 컨트롤러 없이 시작한
        // 페이지에서는 수락한 업데이트에도 `isUpdate`가 꺼져 있어 그 값을 먼저 보지 않는다.
        if (updateAcceptedRef.current) {
          clearApplyTimeout();
          reload();
          return;
        }

        // clientsClaim also fires this on the first install.
        if (!event.isUpdate) return;

        updateAppliedElsewhereRef.current = true;
        setUpdateAppliedElsewhere(true);
        setUpdateReady(true);
      });

      await wb.register();
      if (cancelled) return;

      // sw.js is only refetched on a document navigation, which an SPA never does, so poll for updates ourselves.
      let lastCheckedAt = Date.now();

      // 사람이 누른 확인은 쓰로틀을 건너뛴다. 새 빌드를 찾으면 `waiting`이 이어서 와 배너와 카드가 함께 바뀐다.
      publishAppUpdate({
        checkForUpdate: async () => {
          lastCheckedAt = Date.now();
          // 이미 받고 있거나 받아 둔 빌드가 있으면 서버에 물어볼 것이 없다.
          if (await hasPendingWorker()) return "found";

          let timer: number | undefined;
          const outcome = await Promise.race([
            wb.update().then(
              () => "done" as const,
              () => "failed" as const,
            ),
            new Promise<"timeout">((resolve) => {
              timer = window.setTimeout(
                () => resolve("timeout"),
                UPDATE_CHECK_TIMEOUT_MS,
              );
            }),
          ]);
          window.clearTimeout(timer);
          if (outcome === "failed") return "failed";
          if (await hasPendingWorker()) return "found";
          // 느린 연결에서 답을 끝없이 기다리지 않는다.
          return outcome === "timeout" ? "failed" : "latest";
        },
      });

      const checkForUpdate = () => {
        // A background tab cannot show the banner anyway, and the visible check
        // below fires the moment it comes back.
        if (document.visibilityState !== "visible") return;
        if (Date.now() - lastCheckedAt < UPDATE_CHECK_THROTTLE_MS) return;
        lastCheckedAt = Date.now();
        void wb.update().catch(() => {
          // Offline, or the deploy is mid-flight. The next check picks it up.
        });
      };

      const pollTimer = window.setInterval(
        checkForUpdate,
        UPDATE_POLL_INTERVAL_MS,
      );
      // Returning to the app is the moment a stale build is most likely and the
      // banner is most welcome; the interval only covers sessions left open.
      document.addEventListener("visibilitychange", checkForUpdate);
      window.addEventListener("online", checkForUpdate);

      stopUpdateChecks = () => {
        window.clearInterval(pollTimer);
        document.removeEventListener("visibilitychange", checkForUpdate);
        window.removeEventListener("online", checkForUpdate);
      };
    })().catch(() => {
      // `register()` can reject (missing sw.js, SecurityError); the app works without a SW, so don't leave an unhandled rejection.
    });

    return () => {
      cancelled = true;
      wbRef.current = null;
      stopUpdateChecks?.();
      clearApplyTimeout();
      publishAppUpdate({ checkForUpdate: null });
    };
  }, [clearApplyTimeout, reload]);

  const applyUpdate = useCallback(() => {
    setApplyingUpdate(true);

    if (updateAppliedElsewhereRef.current) {
      reload();
      return;
    }

    updateAcceptedRef.current = true;
    // `skipWaiting()` 뒤에도 브라우저는 옛 워커가 붙잡은 응답이 끝날 때까지 활성화를 미룬다. 그 전에
    // 새로고침하면 옛 워커가 옛 화면을 한 번 더 내주고, 그 화면이 뜨는 사이 새 워커가 활성화되면 옛 청크가
    // 사라져 화면이 뜨다 만다. 그래서 대기 워커가 사라졌을 때(활성화됐거나 더 새 빌드에 밀려 폐기됨)만
    // 새로고침한다. 느린 이미지는 곧 끝나지만 동영상 응답은 오래 열려 있으므로 직접 닫고, 그사이 새로
    // 열린 응답이 있을 수 있어 대기 중이면 닫기와 요청을 되풀이한다.
    const requestActivation = () => {
      releaseMediaResponses();
      // 옛 워커가 캐시에 담으려고 스스로 받고 있는 동영상도 끊게 한다(`public/storage-cache-sw.js`).
      navigator.serviceWorker.controller?.postMessage({
        type: "KMLA_RELEASE_STORAGE_FILLS",
      });
      void wbRef.current?.messageSkipWaiting();
      applyTimeoutRef.current = window.setTimeout(() => {
        applyTimeoutRef.current = null;
        void navigator.serviceWorker.getRegistration().then((registration) => {
          if (!updateAcceptedRef.current || !wbRef.current) return;
          if (registration?.waiting) {
            requestActivation();
            return;
          }
          reload();
        }, reload);
      }, APPLY_UPDATE_TIMEOUT_MS);
    };
    requestActivation();
  }, [reload]);

  useEffect(() => {
    publishAppUpdate({
      updateReady,
      applyingUpdate,
      updateAppliedElsewhere,
      applyUpdate,
    });
  }, [updateReady, applyingUpdate, updateAppliedElsewhere, applyUpdate]);

  return {
    updateReady,
    applyingUpdate,
    updateAppliedElsewhere,
    applyUpdate,
  };
}

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Workbox } from "workbox-window";

import { appBuild } from "~/shared/lib/app-build";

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
 * 적용을 수락한 탭이 새로고침을 넘어 적용을 이어 가게 하는 표시. 세션 저장소인 이유: 이 탭의 새로고침
 * 한두 번만 넘기면 된다.
 */
const APPLY_HANDOFF_KEY = "kmla-online:update-apply:v1";
const APPLY_HANDOFF_TTL_MS = 60_000;
/** 수락 한 번이 스스로 새로고침하는 횟수의 상한. 넘으면 안내로 돌아가 사용자가 다시 누르게 한다. */
const MAX_APPLY_RELOADS = 2;
const CURRENT_BUILD = appBuild?.builtAt ?? "";

/** 이어 갈 적용이 있으면 지금까지의 새로고침 횟수를, 없으면 null을 돌려준다. 표시는 읽으면서 지운다. */
function takeApplyHandoff(): number | null {
  try {
    const stored = sessionStorage.getItem(APPLY_HANDOFF_KEY);
    if (!stored) return null;
    sessionStorage.removeItem(APPLY_HANDOFF_KEY);
    const handoff: unknown = JSON.parse(stored);
    if (typeof handoff !== "object" || handoff === null) return null;
    const { build, reloads, at } = handoff as Record<string, unknown>;
    if (typeof reloads !== "number" || typeof at !== "number") return null;
    // 빌드가 달라졌으면 새로고침이 이미 새 버전을 불러온 것이다.
    if (build !== CURRENT_BUILD) return null;
    if (Date.now() - at > APPLY_HANDOFF_TTL_MS) return null;
    return reloads;
  } catch {
    // 사파리 프라이빗 모드처럼 저장소 접근 자체가 던지는 환경이 있다.
    return null;
  }
}

function writeApplyHandoff(reloads: number): void {
  try {
    sessionStorage.setItem(
      APPLY_HANDOFF_KEY,
      JSON.stringify({ build: CURRENT_BUILD, reloads, at: Date.now() }),
    );
  } catch {
    // 표시를 못 남기면 새로고침 뒤에 안내가 다시 뜰 뿐이다.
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
  const applyReloadsRef = useRef(0);

  const clearApplyTimeout = useCallback(() => {
    if (applyTimeoutRef.current === null) return;
    window.clearTimeout(applyTimeoutRef.current);
    applyTimeoutRef.current = null;
  }, []);

  // `skipWaiting()` 뒤에도 브라우저는 옛 워커가 붙잡은 일이 끝날 때까지 활성화를 미룬다. 재생 중이거나
  // 멈춰 둔 동영상(GIF 포함)의 응답은 이 페이지가 살아 있는 한 끝나지 않아, 기다리기만 하면 "적용 중"에
  // 몇 분씩 멈춘다. 그래서 잠깐만 기다리고 새로고침한다. 페이지가 내려가면 옛 워커가 한가해져 새 워커가
  // 활성화된다. 새로고침이 옛 워커의 화면을 한 번 더 받을 수 있으므로 수락을 표시로 넘겨, 다시 뜬 페이지가
  // 안내를 또 띄우지 않고 적용을 이어 가게 한다.
  const startApplying = useCallback(() => {
    updateAcceptedRef.current = true;
    setApplyingUpdate(true);
    clearApplyTimeout();
    applyTimeoutRef.current = window.setTimeout(() => {
      applyTimeoutRef.current = null;
      if (!updateAcceptedRef.current) return;
      if (applyReloadsRef.current >= MAX_APPLY_RELOADS) {
        updateAcceptedRef.current = false;
        setApplyingUpdate(false);
        return;
      }
      writeApplyHandoff(applyReloadsRef.current + 1);
      reload();
    }, APPLY_UPDATE_TIMEOUT_MS);
    void wbRef.current?.messageSkipWaiting();
  }, [clearApplyTimeout, reload]);

  useEffect(() => {
    if (!import.meta.env.PROD) return;
    if (!("serviceWorker" in navigator)) return;

    let cancelled = false;
    let stopUpdateChecks: (() => void) | null = null;
    const resumedReloads = takeApplyHandoff();

    void (async () => {
      if (resumedReloads !== null) {
        applyReloadsRef.current = resumedReloads;
        setUpdateReady(true);
        setApplyingUpdate(true);
      }

      const wb = new Workbox("/sw.js", {
        scope: "/",
        // Always revalidate imported Push handlers as part of an SW update.
        updateViaCache: "none",
      });
      wbRef.current = wb;

      wb.addEventListener("waiting", () => {
        clearApplyTimeout();
        updateAcceptedRef.current = false;
        updateAppliedElsewhereRef.current = false;
        setApplyingUpdate(false);
        setUpdateAppliedElsewhere(false);
        setUpdateReady(true);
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

      // 새로고침을 넘어온 적용을 잇는다. 대기 워커가 남아 있으면 다시 활성화를 청하고, 이미 활성화됐는데
      // 이 페이지가 옛 화면이면 정해 둔 시간 뒤의 새로고침이 새 화면을 불러온다.
      if (resumedReloads !== null) startApplying();

      // sw.js is only refetched on a document navigation, which an SPA never does, so poll for updates ourselves.
      let lastCheckedAt = Date.now();

      // 사람이 누른 확인은 쓰로틀을 건너뛴다. 새 빌드를 찾으면 `waiting`이 이어서 와 배너와 카드가 함께 바뀐다.
      publishAppUpdate({
        checkForUpdate: async () => {
          lastCheckedAt = Date.now();
          // 이미 받고 있는 빌드가 있으면 `update()`는 그 설치 뒤에 줄을 서서, 내려받기가 끝날 때까지
          // 답하지 않는다. 물어볼 것도 없으니 바로 알린다.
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
      if (cancelled || resumedReloads === null) return;
      setApplyingUpdate(false);
      setUpdateReady(false);
    });

    return () => {
      cancelled = true;
      wbRef.current = null;
      stopUpdateChecks?.();
      clearApplyTimeout();
      publishAppUpdate({ checkForUpdate: null });
    };
  }, [clearApplyTimeout, reload, startApplying]);

  const applyUpdate = useCallback(() => {
    if (updateAppliedElsewhereRef.current) {
      setApplyingUpdate(true);
      reload();
      return;
    }

    applyReloadsRef.current = 0;
    startApplying();
  }, [reload, startApplying]);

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

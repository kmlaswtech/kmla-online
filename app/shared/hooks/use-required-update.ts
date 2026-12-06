import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { useAppUpdate } from "~/shared/hooks/use-service-worker";
import {
  needsClientUpdate,
  subscribeClientCompatCheck,
} from "~/shared/lib/client-compat";
import { reloadPage } from "~/shared/lib/reload-page";
import { useHasUnsavedWork } from "~/shared/lib/unsaved-work";
import { fetchMinClientVersion } from "~/shared/supabase/client-compat";

export { requestClientCompatCheck } from "~/shared/lib/client-compat";

const CHECK_INTERVAL_MS = 60 * 60 * 1000;
const PREPARING_RETRY_MS = 30 * 1000;

/** `none`: 미루지 않음, `active`: 미뤄서 숨김, `used`: 한 번 미뤘으니 더는 미룰 수 없음. */
type Deferral = "none" | "active" | "used";
export type RequiredUpdateStatus = "idle" | "updating" | "preparing";

/** 확인 결과는 탭에 하나다. 루트의 훅 하나가 쓰고 읽는다. */
interface RequiredState {
  required: boolean;
  deferral: Deferral;
}
const INITIAL_STATE: RequiredState = { required: false, deferral: "none" };
let state = INITIAL_STATE;
const stateListeners = new Set<() => void>();

function setState(next: RequiredState) {
  state = next;
  for (const listener of stateListeners) listener();
}

function subscribeState(listener: () => void) {
  stateListeners.add(listener);
  return () => stateListeners.delete(listener);
}

function markRequired() {
  setState({ ...state, required: true });
}

/** 미뤄 둔 창을 다시 띄운다. 그때부터는 미룰 수 없다. */
function endDeferral() {
  if (state.deferral === "active") setState({ ...state, deferral: "used" });
}

export function resetRequiredUpdateForTests(): void {
  state = INITIAL_STATE;
}

/**
 * 서버가 이 빌드보다 새 앱을 요구하면 닫을 수 없는 업데이트 창을 띄운다(기능 명세 §3.7). 앱을 열 때,
 * 돌아올 때, 연결이 돌아올 때, 한 시간마다, 그리고 요청이 서버와 맞지 않아 실패할 때 확인한다.
 * 확인하지 못하면 띄우지 않는다. 일반 새 버전과 달리 사용자 수락을 기다리지 않는 유일한 예외다.
 *
 * 미루기는 작성 내용이 없어지거나 한 시간 확인이 돌 때 끝난다. 화면 복귀로 끝내지 않는 것은 사진을
 * 첨부하려고 카메라를 열었다 돌아오는 것도 화면 복귀이기 때문이다.
 */
export function useRequiredUpdate() {
  const { required, deferral } = useSyncExternalStore(
    subscribeState,
    () => state,
    () => INITIAL_STATE,
  );
  const [status, setStatus] = useState<RequiredUpdateStatus>("idle");
  const unsavedWork = useHasUnsavedWork();
  const { updateReady, applyUpdate, checkForUpdate } = useAppUpdate();
  const checkingRef = useRef(false);
  const applyWhenReadyRef = useRef(false);
  const retryTimerRef = useRef<number | null>(null);

  const check = useCallback(async () => {
    // 한 번 필요해지면 다시 물을 것이 없다.
    if (state.required || checkingRef.current) return;
    checkingRef.current = true;
    try {
      const minVersion = await fetchMinClientVersion();
      if (needsClientUpdate(minVersion)) markRequired();
    } catch {
      // 연결이 없거나 서버에 닿지 못했다. 다음 확인에 맡긴다.
    } finally {
      checkingRef.current = false;
    }
  }, []);

  useEffect(() => {
    void check();
    const checkWhenVisible = () => {
      if (document.visibilityState === "visible") void check();
    };
    const onOnline = () => void check();
    const timer = window.setInterval(() => {
      endDeferral();
      void check();
    }, CHECK_INTERVAL_MS);
    document.addEventListener("visibilitychange", checkWhenVisible);
    window.addEventListener("online", onOnline);
    const unsubscribe = subscribeClientCompatCheck(() => void check());
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", checkWhenVisible);
      window.removeEventListener("online", onOnline);
      unsubscribe();
    };
  }, [check]);

  useEffect(() => {
    if (!unsavedWork) endDeferral();
  }, [unsavedWork]);

  const clearRetry = useCallback(() => {
    if (retryTimerRef.current === null) return;
    window.clearTimeout(retryTimerRef.current);
    retryTimerRef.current = null;
  }, []);

  // 새로 받기 시작한 빌드가 대기 상태가 되면 바로 적용한다.
  useEffect(() => {
    if (!updateReady || !applyWhenReadyRef.current) return;
    applyWhenReadyRef.current = false;
    clearRetry();
    applyUpdate();
  }, [applyUpdate, clearRetry, updateReady]);

  useEffect(() => clearRetry, [clearRetry]);

  const updateRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const update = useCallback(async () => {
    clearRetry();
    if (updateReady) {
      setStatus("updating");
      applyUpdate();
      return;
    }
    // 서비스 워커가 없으면(미지원 브라우저) 다시 불러오는 것이 새 빌드를 받는 길이다.
    if (!checkForUpdate) {
      setStatus("updating");
      reloadPage();
      return;
    }
    setStatus("updating");
    const result = await checkForUpdate();
    if (result === "found") {
      applyWhenReadyRef.current = true;
    } else {
      // 서버는 바뀌었지만 새 화면이 아직 배포되지 않았다.
      setStatus("preparing");
    }
    // 잠시 뒤 다시 시도한다. 받기 시작한 빌드도 설치가 실패하면 대기 상태가 오지 않는다.
    retryTimerRef.current = window.setTimeout(() => {
      retryTimerRef.current = null;
      void updateRef.current();
    }, PREPARING_RETRY_MS);
  }, [applyUpdate, checkForUpdate, clearRetry, updateReady]);

  useEffect(() => {
    updateRef.current = update;
  }, [update]);

  return {
    required,
    visible: required && deferral !== "active",
    canDefer: required && unsavedWork && deferral === "none",
    status,
    update,
    defer: () => {
      // 미루기 전에 시작한 업데이트가 작성 중에 화면을 다시 불러오지 않게 멈춘다.
      clearRetry();
      applyWhenReadyRef.current = false;
      setStatus("idle");
      setState({ ...state, deferral: "active" });
    },
  };
}

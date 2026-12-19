import type {
  PermissionHelpPlatform,
  PushSupport,
} from "~/features/notifications/model/types";
import {
  WEB_PUSH_ENABLED_STORAGE_KEY,
  WEB_PUSH_ENABLING_STORAGE_KEY,
} from "~/shared/lib/user-scoped-storage";
import { getSupabase } from "~/shared/supabase/client";

function isIOS(): boolean {
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

function isStandalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    nav.standalone === true
  );
}

function decodeVapidKey(value: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const raw = atob((value + padding).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (character) => character.charCodeAt(0));
}

/**
 * A misconfigured deploy has to read as "unconfigured" rather than throw out of
 * `atob` or `subscribe()`. An applicationServerKey is an uncompressed P-256
 * point, so anything that is not 65 bytes starting with 0x04 cannot work.
 */
function readVapidKey(): Uint8Array<ArrayBuffer> | null {
  const value = import.meta.env.VITE_WEB_PUSH_VAPID_PUBLIC_KEY?.trim();
  if (!value) return null;

  try {
    const key = decodeVapidKey(value);
    return key.length === 65 && key[0] === 0x04 ? key : null;
  } catch {
    return null;
  }
}

// Workbox registers only after the window `load` event, so a registration may
// not exist yet. A browser with workers blocked never creates one, and
// `serviceWorker.ready` then never settles; without a bound the settings
// clientLoader would stay pending forever with nothing to show the user.
const REGISTRATION_LOOKUP_TIMEOUT_MS = 5000;
// 첫 워커는 앱 셸 전체를 한 파일씩 받은 뒤에야 활성화된다. 요청당 40 ms 지연에서 20초를 넘었으므로
// 아주 느린 회선까지 기다리되, 설치가 실패해 `ready`가 끝나지 않는 경우에는 끝을 둔다.
const ACTIVATION_TIMEOUT_MS = 2 * 60 * 1000;

/** `ready`를 정해진 시간까지만 기다린다. 넘기면 null이다. */
async function waitForReady(
  timeoutMs: number,
): Promise<ServiceWorkerRegistration | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** 이 앱의 등록. 워커가 아직 설치 중이거나, 워커 스크립트를 받는 중이라 워커가 하나도 없을 수 있다. */
async function findRegistration(): Promise<ServiceWorkerRegistration | null> {
  const registration = await navigator.serviceWorker.getRegistration("/");
  if (registration) return registration;
  if (!import.meta.env.PROD) return null;
  return (
    (await waitForReady(REGISTRATION_LOOKUP_TIMEOUT_MS)) ??
    (await navigator.serviceWorker.getRegistration("/")) ??
    null
  );
}

/** 활성화된 등록만. 구독은 활성 워커에만 있으므로 설치 중이면 구독도 없다. */
async function getActiveRegistration(): Promise<ServiceWorkerRegistration | null> {
  const registration = await findRegistration();
  return registration?.active ? registration : null;
}

interface ServerPushStatus {
  subscribed: boolean;
  gone: boolean;
}

/** 이 endpoint로 지금 발송되는지, 서버가 죽은 endpoint로 알고 있는지. 읽지 못하면 null이다. */
async function readServerPushStatus(
  endpoint: string,
): Promise<ServerPushStatus | null> {
  const { data, error } = await getSupabase().rpc("get_my_web_push_status", {
    p_endpoint: endpoint,
  });
  if (error) return null;
  return {
    subscribed: data?.[0]?.subscribed === true,
    gone: data?.[0]?.gone === true,
  };
}

/**
 * VAPID 키를 바꾸면 옛 키로 만든 구독은 Push service가 401/403으로 거부한다. 서버는 그 응답을
 * 설정 실수와 구별할 수 없어 구독을 죽은 것으로 표시하지 않으므로, 여기서 비교해 교체한다.
 */
function isSubscribedWithKey(
  subscription: PushSubscription,
  vapidKey: Uint8Array<ArrayBuffer>,
): boolean {
  const key = subscription.options?.applicationServerKey;
  // 옵션을 알려주지 않는 브라우저는 비교할 수 없으니 맞는 것으로 둔다.
  if (!key) return true;
  const bytes = new Uint8Array(key);
  return (
    bytes.length === vapidKey.length &&
    bytes.every((byte, index) => byte === vapidKey[index])
  );
}

/**
 * 쓸 수 없는 브라우저 구독을 버리고 새로 구독한다. Push service가 404/410으로 죽었다고 답한
 * endpoint를 브라우저는 `pushsubscriptionchange` 없이 계속 돌려줄 수 있고, VAPID 키를 바꾸면 옛 키로
 * 만든 구독은 거부된다. 어느 쪽이든 그대로 다시 올리면 다음 발송에서 또 실패한다.
 */
async function replaceSubscription(
  registration: ServiceWorkerRegistration,
  subscription: PushSubscription,
  vapidKey: Uint8Array<ArrayBuffer>,
): Promise<PushSubscription> {
  await subscription.unsubscribe();
  return registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: vapidKey,
  });
}

/** 서버에 올리고 그 구독으로 실제 발송되는지 돌려준다. */
async function registerSubscription(
  subscription: PushSubscription,
): Promise<boolean> {
  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) {
    throw new Error("Browser returned an incomplete Push subscription");
  }
  const { data, error } = await getSupabase().rpc(
    "register_my_web_push_subscription",
    {
      p_endpoint: json.endpoint,
      p_p256dh: json.keys.p256dh,
      p_auth: json.keys.auth,
      p_expiration_time: subscription.expirationTime ?? undefined,
    },
  );
  if (error) throw error;
  return data === true;
}

/**
 * 등록하고, 서버가 이미 죽은 endpoint라고 답하면 새로 구독해 한 번 더 올린다. 같은 키로 다시
 * 올라온 gone endpoint는 서버가 살리지 않으므로, 등록 결과만 보면 상태를 미리 읽지 않아도 된다.
 */
async function registerLiveSubscription(
  registration: ServiceWorkerRegistration,
  subscription: PushSubscription,
  vapidKey: Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  if (await registerSubscription(subscription)) return true;
  return registerSubscription(
    await replaceSubscription(registration, subscription, vapidKey),
  );
}

/**
 * 권한을 허용한 뒤 구독을 마치기 전에 앱이 닫히거나 실패하면 권한만 남는다. 그 상태는 알림 설정에서 끈
 * 기기와 같아 보이므로, 켜는 중이라는 표시를 남겨 다음 실행의 `resyncWebPushSubscription()`이 이어서 켠다.
 */
/** 기록했으면 true다. 저장소를 쓸 수 없으면 이어서 켜지 못할 뿐 켜기는 막지 않는다. */
function markEnabling(enabling: boolean): boolean {
  try {
    if (enabling) {
      window.localStorage.setItem(WEB_PUSH_ENABLING_STORAGE_KEY, "1");
    } else {
      window.localStorage.removeItem(WEB_PUSH_ENABLING_STORAGE_KEY);
    }
    return true;
  } catch {
    return false;
  }
}

function isEnabling(): boolean {
  try {
    return window.localStorage.getItem(WEB_PUSH_ENABLING_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

/**
 * 이 기기에서 이 계정이 Push를 켜 두었다는 표시. 브라우저가 구독을 스스로 지우면(iOS가 카드 없는 Push를
 * 이유로 끊는 경우 등) 권한만 남아 알림 설정에서 끈 기기와 같아 보인다. 이 표시가 있으면 끈 것이 아니므로
 * `resyncWebPushSubscription()`이 다시 구독한다. 저장소를 쓸 수 없으면 되살리지 못할 뿐이다.
 */
function markEnabled(): void {
  try {
    window.localStorage.setItem(WEB_PUSH_ENABLED_STORAGE_KEY, "1");
  } catch {
    // 표시가 없으면 사라진 구독을 되살리지 않을 뿐이다.
  }
}

/**
 * 끄기·로그아웃·탈퇴·권한 회수가 있었던 횟수. 구독을 확인하거나 켜는 작업은 서버 응답을 기다리는 사이
 * 사용자가 끌 수 있다. 시작할 때의 값과 달라졌으면 그 작업은 켜 둠 표시를 남기지 않는다. 남기면 끈 기기가
 * 다음 확인에서 다시 구독된다.
 */
let turnedOffCount = 0;

function markTurnedOff(): void {
  turnedOffCount += 1;
  try {
    window.localStorage.removeItem(WEB_PUSH_ENABLED_STORAGE_KEY);
  } catch {
    // 지울 표시가 없다.
  }
}

function isEnabledHere(): boolean {
  try {
    return window.localStorage.getItem(WEB_PUSH_ENABLED_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

/**
 * 권한을 받은 기기를 구독하고 서버에 올린다. 끝나면 켜는 중 표시를 지운다. 활성화를 기다리는 사이 로그아웃·
 * 탈퇴·끄기·다른 계정 로그인이 표시를 지웠으면 켜려던 사람이 떠난 것이라 구독하지 않고 false를 돌려준다.
 * 표시를 기록하지 못했으면(`tracked`가 false) 사라졌는지 알 수 없으므로 확인하지 않는다.
 */
async function subscribeThisDevice(
  vapidKey: Uint8Array<ArrayBuffer>,
  tracked: boolean,
): Promise<boolean> {
  const startedAt = turnedOffCount;
  // `pushManager.subscribe()` rejects with AbortError unless the registration
  // has an *active* worker.
  const found = await findRegistration();
  const registration = found?.active
    ? found
    : found && (await waitForReady(ACTIVATION_TIMEOUT_MS));
  if (!registration) throw new Error("Service worker is not ready");
  if (tracked && !isEnabling()) return false;
  if (startedAt !== turnedOffCount) return false;
  const existing = await registration.pushManager.getSubscription();
  const subscription = !existing
    ? await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: vapidKey,
      })
    : isSubscribedWithKey(existing, vapidKey)
      ? existing
      : await replaceSubscription(registration, existing, vapidKey);
  // 새로 구독한 것까지 서버가 거부하면 스위치만 꺼진 채 남지 않도록 실패로 알린다.
  if (!(await registerLiveSubscription(registration, subscription, vapidKey))) {
    throw new Error("Push subscription was refused by the server");
  }
  markEnabling(false);
  if (startedAt === turnedOffCount) markEnabled();
  return true;
}

export async function getPushSupport(): Promise<PushSupport> {
  if (
    !("Notification" in window) ||
    !("serviceWorker" in navigator) ||
    !("PushManager" in window)
  ) {
    return { state: "unsupported" };
  }
  if (isIOS() && !isStandalone()) return { state: "ios-browser" };
  if (!readVapidKey()) return { state: "unconfigured" };

  const registration = await findRegistration();
  if (!registration) return { state: "unsupported" };
  // 첫 워커가 설치 중이면 구독이 있을 수 없다. 활성화를 기다리면 그동안 알림 안내 창과 설정
  // 스위치가 뜨지 않는다. 권한은 워커 없이 물을 수 있고, 구독은 `enableWebPush()`가 기다린다.
  if (!registration.active) {
    return {
      state: "available",
      permission: Notification.permission,
      subscribed: false,
    };
  }
  const subscription = await registration.pushManager.getSubscription();
  const subscribed = subscription
    ? (await readServerPushStatus(subscription.endpoint))?.subscribed === true
    : false;
  return {
    state: "available",
    permission: Notification.permission,
    subscribed,
  };
}

/**
 * Push를 쓸 수 있는 기기인데 꺼져 있는가. 알림함의 안내 한 줄이 쓴다. 서버 구독 확인은 앱을 열 때
 * 빠진 기록을 다시 등록하는 동안이나 요청이 실패하면 "아니오"로 와서, 브라우저 권한과 구독만 본다.
 */
export async function isWebPushOffOnThisDevice(): Promise<boolean> {
  if (
    !("Notification" in window) ||
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    (isIOS() && !isStandalone()) ||
    !readVapidKey()
  ) {
    return false;
  }
  if (Notification.permission !== "granted") return true;
  const registration = await findRegistration();
  if (!registration) return false;
  // 활성화 전에는 구독이 있을 수 없다.
  if (!registration.active) return true;
  return !(await registration.pushManager.getSubscription());
}

export async function enableWebPush(): Promise<PushSupport> {
  // 권한은 첫 await보다 먼저 묻는다. 서비스 워커·구독 확인을 기다린 뒤에 물으면 탭의
  // 사용자 활성화가 식어, 브라우저가 첫 요청을 창 없이 흘려보내고 두 번째 탭에서야 묻는다.
  const permissionRequest =
    readVapidKey() &&
    "Notification" in window &&
    Notification.permission === "default"
      ? Notification.requestPermission()
      : null;

  const initial = await getPushSupport();
  if (initial.state !== "available") return initial;

  const vapidKey = readVapidKey();
  if (!vapidKey) throw new Error("Web Push public key is not configured");

  const requested = permissionRequest
    ? await permissionRequest
    : initial.permission;
  // 설치형 Android 앱은 OS 권한 창을 거치며 반환값이 실제 상태보다 늦을 수 있어 현재 값도 본다.
  const permission =
    requested === "granted" ? requested : Notification.permission;
  if (permission !== "granted") {
    return { state: "available", permission, subscribed: false };
  }

  const subscribed = await subscribeThisDevice(vapidKey, markEnabling(true));
  return { state: "available", permission, subscribed };
}

let resyncing: Promise<void> = Promise.resolve();

/**
 * 브라우저의 구독을 서버가 모르거나 죽은 endpoint로 알고 있으면 다시 등록한다(죽었으면 새로 구독해서). 서비스 워커의 `pushsubscriptionchange`는 로그인 세션이 없어 새 endpoint를 못 올리므로 그 나머지 절반이다.
 * 끈 기기의 없는 구독은 만들지 않는다 — `disableWebPush()`가 권한은 남기고 구독만 해지하기 때문이다. 다만 권한을
 * 허용하고 켜기를 마치지 못한 기기(`markEnabling`)는 이어서 켜고, 켜 둔 기기(`markEnabled`)에서 브라우저가
 * 구독을 지웠으면 다시 구독한다.
 * 배경 정비라 실패는 삼키고 다음 실행에서 다시 시도한다. 겹쳐 불리면 앞선 확인이 끝난 뒤에 돈다. 함께 돌면
 * 같은 구독을 둘이 교체하고, 앞선 것을 그대로 돌려주면 그사이 로그인한 다른 계정의 확인이 빠진다.
 */
export function resyncWebPushSubscription(): Promise<void> {
  resyncing = resyncing.then(resyncOnce);
  return resyncing;
}

async function resyncOnce(): Promise<void> {
  try {
    if (
      !("Notification" in window) ||
      !("serviceWorker" in navigator) ||
      !("PushManager" in window)
    ) {
      return;
    }
    if (Notification.permission !== "granted") {
      // 권한을 거두었으면 켜려던 뜻도, 켜 둔 것도 거둔 것이다.
      markEnabling(false);
      markTurnedOff();
      return;
    }
    const vapidKey = readVapidKey();
    if (!vapidKey) return;
    const startedAt = turnedOffCount;

    if (isEnabling()) {
      await subscribeThisDevice(vapidKey, true);
      return;
    }

    const registration = await getActiveRegistration();
    if (!registration) return;
    const existing = await registration.pushManager.getSubscription();
    if (!existing) {
      // 켜 둔 기기인데 브라우저가 구독을 지웠다. 끈 것이 아니므로 다시 구독한다.
      if (isEnabledHere()) await subscribeThisDevice(vapidKey, false);
      return;
    }

    if (!isSubscribedWithKey(existing, vapidKey)) {
      const live = await registerLiveSubscription(
        registration,
        await replaceSubscription(registration, existing, vapidKey),
        vapidKey,
      );
      if (live && startedAt === turnedOffCount) markEnabled();
      return;
    }

    // 흔한 경우는 "이미 맞다"이므로 읽기 한 번으로 끝내고, 어긋난 경우에만 쓴다.
    const status = await readServerPushStatus(existing.endpoint);
    if (!status) return;
    if (status.subscribed) {
      // 이 표시가 생기기 전에 켠 기기도 여기서 표시를 얻는다.
      if (startedAt === turnedOffCount) markEnabled();
      return;
    }

    const live = await registerLiveSubscription(
      registration,
      status.gone
        ? await replaceSubscription(registration, existing, vapidKey)
        : existing,
      vapidKey,
    );
    if (live && startedAt === turnedOffCount) markEnabled();
  } catch {
    // 다음 실행에서 다시 시도한다.
  }
}

/**
 * 차단된 알림 권한을 어디서 풀지 고른다. 웹은 그 설정 화면을 직접 열 수 없어 경로를 글로 안내해야 한다.
 * iOS 브라우저 탭은 Push 자체를 못 쓰므로(`ios-browser`) 여기 오는 iOS는 홈 화면 앱뿐이다.
 */
export function getPermissionHelpPlatform(): PermissionHelpPlatform {
  if (isIOS()) return "ios-app";
  if (/Android/i.test(navigator.userAgent)) {
    return isStandalone() ? "android-app" : "android-browser";
  }
  return isStandalone() ? "desktop-app" : "desktop-browser";
}

/**
 * 알림 권한이 바뀌었을 수 있는 순간마다 `onChange`를 부른다. 브라우저·OS 설정에서 차단을 풀고 돌아온 경우가 대상이다.
 * `permissions` 변경 이벤트가 정확하지만 모든 브라우저가 알림 권한에 주지는 않아 화면 복귀도 함께 본다.
 */
export function watchNotificationPermission(onChange: () => void): () => void {
  let status: PermissionStatus | null = null;
  let disposed = false;
  const onVisible = () => {
    if (document.visibilityState === "visible") onChange();
  };

  window.addEventListener("focus", onChange);
  document.addEventListener("visibilitychange", onVisible);
  void navigator.permissions
    ?.query({ name: "notifications" })
    .then((result) => {
      if (disposed) return;
      status = result;
      status.addEventListener("change", onChange);
    })
    .catch(() => {
      // 질의를 못 하는 브라우저는 화면 복귀만으로 다시 확인한다.
    });

  return () => {
    disposed = true;
    window.removeEventListener("focus", onChange);
    document.removeEventListener("visibilitychange", onVisible);
    status?.removeEventListener("change", onChange);
  };
}

export async function disableWebPush(): Promise<void> {
  markEnabling(false);
  markTurnedOff();
  if (!("serviceWorker" in navigator)) return;
  const registration = await getActiveRegistration();
  if (!registration) return;
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) return;

  const { error } = await getSupabase().rpc(
    "unregister_my_web_push_subscription",
    { p_endpoint: subscription.endpoint },
  );
  if (error) throw error;
  await subscription.unsubscribe();
}

/** 로그아웃과 탈퇴가 정리할 이 브라우저의 구독. */
async function getBrowserSubscription(): Promise<PushSubscription | null> {
  if (!("serviceWorker" in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration("/");
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/** 이 브라우저의 구독만 끊는다. 탈퇴처럼 서버 행이 이미 지워져 RPC를 부를 수 없을 때 쓴다. */
export async function unsubscribeWebPushLocally(): Promise<void> {
  markEnabling(false);
  markTurnedOff();
  await (await getBrowserSubscription())?.unsubscribe();
}

export async function disconnectWebPushForLogout(): Promise<void> {
  markEnabling(false);
  markTurnedOff();
  const subscription = await getBrowserSubscription();
  if (!subscription) return;

  try {
    // rpc는 실패해도 throw하지 않고 `error`로 돌려준다. 호출부가 실패를 알 수 있게 던진다.
    const { error } = await getSupabase().rpc(
      "unregister_my_web_push_subscription",
      { p_endpoint: subscription.endpoint },
    );
    if (error) throw error;
  } finally {
    await subscription.unsubscribe();
  }
}

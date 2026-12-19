import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getSupabase, rpc } = vi.hoisted(() => ({
  getSupabase: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("~/shared/supabase/client", () => ({ getSupabase }));

import {
  disableWebPush,
  disconnectWebPushForLogout,
  enableWebPush,
  getPushSupport,
  isWebPushOffOnThisDevice,
  resyncWebPushSubscription,
} from "~/features/notifications/data/push";

describe("Web Push configuration", () => {
  // 0x04 followed by 64 bytes: the shape `subscribe()` requires of an
  // applicationServerKey.
  const VALID_VAPID_KEY =
    "BAABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4fICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8";
  const getRegistration = vi.fn();
  const requestPermission = vi.fn();

  beforeEach(() => {
    getSupabase.mockReset();
    rpc.mockReset();
    getRegistration.mockReset();
    requestPermission.mockReset();
    getSupabase.mockReturnValue({ rpc });
    vi.stubEnv("VITE_WEB_PUSH_VAPID_PUBLIC_KEY", "");
    const notification = {
      permission: "default",
      requestPermission,
    };
    const pushManager = class PushManager {};
    const stored = new Map<string, string>();
    vi.stubGlobal("window", {
      Notification: notification,
      PushManager: pushManager,
      localStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
        removeItem: (key: string) => stored.delete(key),
      },
    });
    vi.stubGlobal("Notification", notification);
    vi.stubGlobal("PushManager", pushManager);
    vi.stubGlobal("navigator", {
      maxTouchPoints: 0,
      platform: "Win32",
      serviceWorker: { getRegistration },
      userAgent: "test",
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("reports missing VAPID configuration without checking a worker", async () => {
    await expect(getPushSupport()).resolves.toEqual({ state: "unconfigured" });
    expect(getRegistration).not.toHaveBeenCalled();
  });

  it("does not request permission when VAPID is unconfigured", async () => {
    await expect(enableWebPush()).resolves.toEqual({ state: "unconfigured" });
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it.each([
    // The placeholder from supabase/functions/.env.example: pads to three "="
    // and used to throw InvalidCharacterError straight out of atob.
    ["a placeholder that is not base64", "replace-with-vapid-public-key"],
    ["valid base64 that is not a P-256 point", "dGVzdA"],
  ])("treats %s as unconfigured", async (_label, value) => {
    vi.stubEnv("VITE_WEB_PUSH_VAPID_PUBLIC_KEY", value);

    await expect(getPushSupport()).resolves.toEqual({ state: "unconfigured" });
    expect(getRegistration).not.toHaveBeenCalled();
  });

  it("reports a browser subscription only when it is registered for the account", async () => {
    vi.stubEnv("VITE_WEB_PUSH_VAPID_PUBLIC_KEY", VALID_VAPID_KEY);
    const subscription = { endpoint: "https://push.example/subscription" };
    getRegistration.mockResolvedValue({
      active: {},
      pushManager: { getSubscription: vi.fn().mockResolvedValue(subscription) },
    });
    rpc.mockResolvedValue({ data: [{ subscribed: true }], error: null });

    await expect(getPushSupport()).resolves.toEqual({
      state: "available",
      permission: "default",
      subscribed: true,
    });
    expect(rpc).toHaveBeenCalledWith("get_my_web_push_status", {
      p_endpoint: subscription.endpoint,
    });
  });

  it("reports a browser subscription missing from the account as disabled", async () => {
    vi.stubEnv("VITE_WEB_PUSH_VAPID_PUBLIC_KEY", VALID_VAPID_KEY);
    getRegistration.mockResolvedValue({
      active: {},
      pushManager: {
        getSubscription: vi
          .fn()
          .mockResolvedValue({ endpoint: "https://push.example/orphaned" }),
      },
    });
    rpc.mockResolvedValue({ data: [{ subscribed: false }], error: null });

    await expect(getPushSupport()).resolves.toEqual({
      state: "available",
      permission: "default",
      subscribed: false,
    });
  });

  it("keeps settings available when account subscription status cannot be loaded", async () => {
    vi.stubEnv("VITE_WEB_PUSH_VAPID_PUBLIC_KEY", VALID_VAPID_KEY);
    getRegistration.mockResolvedValue({
      active: {},
      pushManager: {
        getSubscription: vi
          .fn()
          .mockResolvedValue({ endpoint: "https://push.example/unavailable" }),
      },
    });
    rpc.mockResolvedValue({ data: null, error: new Error("network error") });

    await expect(getPushSupport()).resolves.toEqual({
      state: "available",
      permission: "default",
      subscribed: false,
    });
  });

  it("re-registers an existing browser subscription missing from the account", async () => {
    vi.stubEnv("VITE_WEB_PUSH_VAPID_PUBLIC_KEY", VALID_VAPID_KEY);
    const notification = {
      permission: "granted",
      requestPermission,
    };
    vi.stubGlobal("window", {
      Notification: notification,
      PushManager,
    });
    vi.stubGlobal("Notification", notification);
    const subscription = {
      endpoint: "https://push.example/orphaned",
      expirationTime: null,
      toJSON: () => ({
        endpoint: "https://push.example/orphaned",
        keys: { auth: "auth", p256dh: "p256dh" },
      }),
    };
    getRegistration.mockResolvedValue({
      active: {},
      pushManager: {
        getSubscription: vi.fn().mockResolvedValue(subscription),
      },
    });
    rpc
      .mockResolvedValueOnce({
        data: [{ subscribed: false, gone: false }],
        error: null,
      })
      .mockResolvedValueOnce({ data: true, error: null });

    await expect(enableWebPush()).resolves.toEqual({
      state: "available",
      permission: "granted",
      subscribed: true,
    });
    expect(rpc).toHaveBeenNthCalledWith(
      2,
      "register_my_web_push_subscription",
      {
        p_auth: "auth",
        p_endpoint: subscription.endpoint,
        p_expiration_time: undefined,
        p_p256dh: "p256dh",
      },
    );
  });

  describe("an endpoint the push service already ended", () => {
    function grantPermission() {
      vi.stubEnv("VITE_WEB_PUSH_VAPID_PUBLIC_KEY", VALID_VAPID_KEY);
      const notification = { permission: "granted", requestPermission };
      vi.stubGlobal("window", { Notification: notification, PushManager });
      vi.stubGlobal("Notification", notification);
    }

    function pushSubscription(endpoint: string) {
      return {
        endpoint,
        expirationTime: null,
        unsubscribe: vi.fn().mockResolvedValue(true),
        toJSON: () => ({ endpoint, keys: { auth: "auth", p256dh: "p256dh" } }),
      };
    }

    function goneSetup() {
      grantPermission();
      const stale = pushSubscription("https://push.example/stale");
      const fresh = pushSubscription("https://push.example/fresh");
      const subscribe = vi.fn().mockResolvedValue(fresh);
      getRegistration.mockResolvedValue({
        active: {},
        pushManager: {
          getSubscription: vi.fn().mockResolvedValue(stale),
          subscribe,
        },
      });
      // 서버는 같은 키로 다시 올라온 gone endpoint를 살리지 않고 false로 답한다.
      rpc.mockImplementation((name: string, args: { p_endpoint: string }) =>
        Promise.resolve(
          name === "get_my_web_push_status"
            ? { data: [{ subscribed: false, gone: true }], error: null }
            : { data: args.p_endpoint === fresh.endpoint, error: null },
        ),
      );
      return { stale, fresh, subscribe };
    }

    it("is replaced with a new subscription when Push is turned on", async () => {
      const { stale, fresh, subscribe } = goneSetup();

      await expect(enableWebPush()).resolves.toMatchObject({
        subscribed: true,
      });
      expect(stale.unsubscribe).toHaveBeenCalledOnce();
      expect(subscribe).toHaveBeenCalledOnce();
      expect(rpc).toHaveBeenCalledWith(
        "register_my_web_push_subscription",
        expect.objectContaining({ p_endpoint: fresh.endpoint }),
      );
    });

    it("is replaced in the background once the server refuses it", async () => {
      const { stale, fresh, subscribe } = goneSetup();

      await resyncWebPushSubscription();

      expect(stale.unsubscribe).toHaveBeenCalledOnce();
      expect(subscribe).toHaveBeenCalledOnce();
      expect(rpc).toHaveBeenLastCalledWith(
        "register_my_web_push_subscription",
        expect.objectContaining({ p_endpoint: fresh.endpoint }),
      );
    });
  });

  it("fails loudly when the server refuses even a fresh subscription", async () => {
    vi.stubEnv("VITE_WEB_PUSH_VAPID_PUBLIC_KEY", VALID_VAPID_KEY);
    const notification = { permission: "granted", requestPermission };
    vi.stubGlobal("window", { Notification: notification, PushManager });
    vi.stubGlobal("Notification", notification);
    const subscription = (endpoint: string) => ({
      endpoint,
      expirationTime: null,
      unsubscribe: vi.fn().mockResolvedValue(true),
      toJSON: () => ({ endpoint, keys: { auth: "auth", p256dh: "p256dh" } }),
    });
    getRegistration.mockResolvedValue({
      active: {},
      pushManager: {
        getSubscription: vi
          .fn()
          .mockResolvedValue(subscription("https://push.example/a")),
        subscribe: vi
          .fn()
          .mockResolvedValue(subscription("https://push.example/b")),
      },
    });
    rpc.mockImplementation((name: string) =>
      Promise.resolve(
        name === "get_my_web_push_status"
          ? { data: [{ subscribed: false, gone: true }], error: null }
          : { data: false, error: null },
      ),
    );

    await expect(enableWebPush()).rejects.toThrow(/refused/);
  });

  it("replaces a subscription made with a previous VAPID key", async () => {
    vi.stubEnv("VITE_WEB_PUSH_VAPID_PUBLIC_KEY", VALID_VAPID_KEY);
    const notification = { permission: "granted", requestPermission };
    vi.stubGlobal("window", { Notification: notification, PushManager });
    vi.stubGlobal("Notification", notification);
    const oldKey = new Uint8Array(65).fill(4).buffer;
    const stale = {
      endpoint: "https://push.example/old-key",
      expirationTime: null,
      options: { applicationServerKey: oldKey },
      unsubscribe: vi.fn().mockResolvedValue(true),
      toJSON: () => ({
        endpoint: "https://push.example/old-key",
        keys: { auth: "auth", p256dh: "p256dh" },
      }),
    };
    const fresh = {
      endpoint: "https://push.example/new-key",
      expirationTime: null,
      toJSON: () => ({
        endpoint: "https://push.example/new-key",
        keys: { auth: "auth2", p256dh: "p256dh2" },
      }),
    };
    const subscribe = vi.fn().mockResolvedValue(fresh);
    getRegistration.mockResolvedValue({
      active: {},
      pushManager: {
        getSubscription: vi.fn().mockResolvedValue(stale),
        subscribe,
      },
    });
    rpc.mockResolvedValue({ data: true, error: null });

    await resyncWebPushSubscription();

    expect(stale.unsubscribe).toHaveBeenCalledOnce();
    // 서버 상태를 읽을 필요 없이 키만 보고 교체한다.
    expect(rpc).not.toHaveBeenCalledWith(
      "get_my_web_push_status",
      expect.anything(),
    );
    expect(rpc).toHaveBeenCalledWith(
      "register_my_web_push_subscription",
      expect.objectContaining({ p_endpoint: fresh.endpoint }),
    );
  });

  it("still drops the browser subscription when server cleanup fails on logout", async () => {
    const unsubscribe = vi.fn().mockResolvedValue(true);
    getRegistration.mockResolvedValue({
      pushManager: {
        getSubscription: vi.fn().mockResolvedValue({
          endpoint: "https://push.example/logout",
          unsubscribe,
        }),
      },
    });
    const failure = new Error("expired session");
    rpc.mockResolvedValue({ data: null, error: failure });

    await expect(disconnectWebPushForLogout()).rejects.toBe(failure);
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("asks for permission before waiting on the worker", () => {
    vi.stubEnv("VITE_WEB_PUSH_VAPID_PUBLIC_KEY", VALID_VAPID_KEY);
    getRegistration.mockReturnValue(new Promise(() => undefined));
    requestPermission.mockResolvedValue("granted");

    void enableWebPush();

    // 첫 await 전에 불려야 탭의 사용자 활성화 안에서 권한 창이 뜬다.
    expect(requestPermission).toHaveBeenCalledOnce();
  });

  it("trusts the live permission when the request resolves stale", async () => {
    vi.stubEnv("VITE_WEB_PUSH_VAPID_PUBLIC_KEY", VALID_VAPID_KEY);
    const notification = {
      permission: "default",
      requestPermission: vi.fn(() => {
        notification.permission = "granted";
        return Promise.resolve("default");
      }),
    };
    vi.stubGlobal("window", { Notification: notification, PushManager });
    vi.stubGlobal("Notification", notification);
    const subscription = {
      endpoint: "https://push.example/new",
      expirationTime: null,
      toJSON: () => ({
        endpoint: "https://push.example/new",
        keys: { auth: "auth", p256dh: "p256dh" },
      }),
    };
    getRegistration.mockResolvedValue({
      active: {},
      pushManager: {
        getSubscription: vi.fn().mockResolvedValue(null),
        subscribe: vi.fn().mockResolvedValue(subscription),
      },
    });
    rpc.mockResolvedValue({ data: true, error: null });

    await expect(enableWebPush()).resolves.toEqual({
      state: "available",
      permission: "granted",
      subscribed: true,
    });
  });

  it("stops waiting for a worker that never becomes ready", async () => {
    vi.useFakeTimers();
    vi.stubEnv("PROD", true);
    vi.stubEnv("VITE_WEB_PUSH_VAPID_PUBLIC_KEY", VALID_VAPID_KEY);
    getRegistration.mockResolvedValue(undefined);
    vi.stubGlobal("navigator", {
      maxTouchPoints: 0,
      platform: "Win32",
      // A browser with service workers blocked never settles `ready`.
      serviceWorker: { getRegistration, ready: new Promise(() => undefined) },
      userAgent: "test",
    });

    const support = getPushSupport();
    await vi.advanceTimersByTimeAsync(5000);

    await expect(support).resolves.toEqual({ state: "unsupported" });
  });

  describe("while the first worker is not active yet", () => {
    // 첫 방문의 워커는 앱 셸 전체를 한 파일씩 받은 뒤에야 활성화된다. 느린 회선에서는 수십 초다.
    // 그 전에도 `sw.js`를 받는 동안은 등록만 있고 워커 칸이 모두 비어 있다.
    function stubPendingWorker({ scriptArrived = true } = {}) {
      const activated = {
        active: {},
        pushManager: {
          getSubscription: vi.fn().mockResolvedValue(null),
          subscribe: vi.fn().mockResolvedValue({
            endpoint: "https://push.example/subscription",
            expirationTime: null,
            options: {},
            toJSON: () => ({
              endpoint: "https://push.example/subscription",
              keys: { p256dh: "p256dh", auth: "auth" },
            }),
          }),
        },
      };
      let activate!: () => void;
      const ready = new Promise((resolve) => {
        activate = () => resolve(activated);
      });
      // `subscribe()` throws AbortError on this one, so it must not be used.
      const pending = {
        active: null,
        installing: scriptArrived ? { state: "installing" } : null,
        waiting: null,
        pushManager: { getSubscription: vi.fn(), subscribe: vi.fn() },
      };
      getRegistration.mockResolvedValue(pending);
      vi.stubGlobal("navigator", {
        maxTouchPoints: 0,
        platform: "Win32",
        serviceWorker: { getRegistration, ready },
        userAgent: "test",
      });
      return { pending, activated, activate };
    }

    beforeEach(() => {
      vi.useFakeTimers();
      vi.stubEnv("PROD", true);
      vi.stubEnv("VITE_WEB_PUSH_VAPID_PUBLIC_KEY", VALID_VAPID_KEY);
    });

    it("offers Push as off rather than unsupported", async () => {
      const { pending } = stubPendingWorker();

      await expect(getPushSupport()).resolves.toEqual({
        state: "available",
        permission: "default",
        subscribed: false,
      });
      expect(pending.pushManager.getSubscription).not.toHaveBeenCalled();
    });

    it.each([
      ["while the worker installs", true],
      ["before the worker script has arrived", false],
    ])(
      "subscribes once the worker activates when asked %s",
      async (_label, scriptArrived) => {
        const { pending, activated, activate } = stubPendingWorker({
          scriptArrived,
        });
        requestPermission.mockResolvedValue("granted");
        rpc.mockResolvedValue({ data: true, error: null });

        const result = enableWebPush();
        await vi.advanceTimersByTimeAsync(30_000);
        activate();

        await expect(result).resolves.toEqual({
          state: "available",
          permission: "granted",
          subscribed: true,
        });
        expect(activated.pushManager.subscribe).toHaveBeenCalled();
        expect(pending.pushManager.subscribe).not.toHaveBeenCalled();
      },
    );

    it.each([
      ["logging out", () => disconnectWebPushForLogout()],
      ["turning Push off", () => disableWebPush()],
    ])(
      "does not subscribe when the user is gone by %s before activation",
      async (_label, leave) => {
        const { activated, activate } = stubPendingWorker();
        requestPermission.mockResolvedValue("granted");
        rpc.mockResolvedValue({ data: true, error: null });

        const result = enableWebPush();
        await vi.advanceTimersByTimeAsync(10_000);
        await leave();
        activate();

        await expect(result).resolves.toMatchObject({ subscribed: false });
        expect(activated.pushManager.subscribe).not.toHaveBeenCalled();
      },
    );

    it("gives up on a worker that never activates", async () => {
      stubPendingWorker();
      requestPermission.mockResolvedValue("granted");

      const result = enableWebPush();
      const settled = expect(result).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(2 * 60 * 1000);

      await settled;
    });

    describe("when turning Push on did not finish", () => {
      async function grantAndTimeOut() {
        const worker = stubPendingWorker();
        requestPermission.mockImplementation(() => {
          vi.stubGlobal("Notification", {
            permission: "granted",
            requestPermission,
          });
          return Promise.resolve("granted");
        });
        rpc.mockResolvedValue({ data: true, error: null });
        const result = enableWebPush();
        const settled = expect(result).rejects.toThrow();
        await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
        await settled;
        // 다음 실행에는 워커가 이미 활성화되어 있다.
        getRegistration.mockResolvedValue(worker.activated);
        return worker;
      }

      it("finishes at the next launch", async () => {
        const { activated } = await grantAndTimeOut();

        await resyncWebPushSubscription();

        expect(activated.pushManager.subscribe).toHaveBeenCalledOnce();
        expect(rpc).toHaveBeenCalledWith(
          "register_my_web_push_subscription",
          expect.objectContaining({
            p_endpoint: "https://push.example/subscription",
          }),
        );
      });

      // 켜기를 마친 기기는 켜 둔 기기다. 브라우저가 구독을 지우면 끈 것이 아니므로 다시 구독한다.
      it("subscribes again when the browser later drops the subscription", async () => {
        const { activated } = await grantAndTimeOut();
        await resyncWebPushSubscription();
        activated.pushManager.getSubscription.mockResolvedValue(null);

        await resyncWebPushSubscription();

        expect(activated.pushManager.subscribe).toHaveBeenCalledTimes(2);
      });

      it("does not finish after Push was turned off in settings", async () => {
        const { activated } = await grantAndTimeOut();

        await disableWebPush();
        await resyncWebPushSubscription();

        expect(activated.pushManager.subscribe).not.toHaveBeenCalled();
      });

      it("does not finish after logging out", async () => {
        const { activated } = await grantAndTimeOut();

        await disconnectWebPushForLogout();
        await resyncWebPushSubscription();

        expect(activated.pushManager.subscribe).not.toHaveBeenCalled();
      });

      it("gives up once the permission is taken back", async () => {
        const { activated } = await grantAndTimeOut();
        vi.stubGlobal("Notification", {
          permission: "default",
          requestPermission,
        });
        await resyncWebPushSubscription();
        vi.stubGlobal("Notification", {
          permission: "granted",
          requestPermission,
        });

        await resyncWebPushSubscription();

        expect(activated.pushManager.subscribe).not.toHaveBeenCalled();
      });
    });

    it("counts Push as off on this device", async () => {
      vi.stubGlobal("Notification", {
        permission: "granted",
        requestPermission,
      });
      stubPendingWorker();

      await expect(isWebPushOffOnThisDevice()).resolves.toBe(true);
    });
  });

  describe("whether Push is off on this device", () => {
    function stubSubscription(subscription: { endpoint: string } | null) {
      getRegistration.mockResolvedValue({
        active: {},
        pushManager: {
          getSubscription: vi.fn().mockResolvedValue(subscription),
        },
      });
    }

    beforeEach(() => {
      vi.stubEnv("VITE_WEB_PUSH_VAPID_PUBLIC_KEY", VALID_VAPID_KEY);
    });

    it.each(["default", "denied"])(
      "is off while permission is %s",
      async (permission) => {
        vi.stubGlobal("Notification", { permission, requestPermission });
        stubSubscription(null);

        await expect(isWebPushOffOnThisDevice()).resolves.toBe(true);
      },
    );

    it("is off when permission is granted but the browser has no subscription", async () => {
      vi.stubGlobal("Notification", {
        permission: "granted",
        requestPermission,
      });
      stubSubscription(null);

      await expect(isWebPushOffOnThisDevice()).resolves.toBe(true);
    });

    // 서버 기록은 앱을 열 때 다시 등록하는 동안이나 요청이 실패하면 "아니오"로 올 수 있다.
    it("trusts the browser subscription without asking the server", async () => {
      vi.stubGlobal("Notification", {
        permission: "granted",
        requestPermission,
      });
      stubSubscription({ endpoint: "https://push.example/subscription" });

      await expect(isWebPushOffOnThisDevice()).resolves.toBe(false);
      expect(rpc).not.toHaveBeenCalled();
    });

    it("is not off where Push cannot be used at all", async () => {
      vi.stubEnv("VITE_WEB_PUSH_VAPID_PUBLIC_KEY", "");

      await expect(isWebPushOffOnThisDevice()).resolves.toBe(false);
    });
  });
});

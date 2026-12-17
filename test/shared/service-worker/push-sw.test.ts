import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

import { beforeEach, describe, expect, it, vi } from "vitest";

type WorkerListener = (event: any) => void;

const validPayload = {
  notificationId: "018f3f14-9b9a-7c1d-a1b2-0123456789ab",
  deliveryId: "018f3f15-40c7-7d25-b2c3-abcdef012345",
  groupingKey: "018f3f16-40c7-7d25-b2c3-abcdef012345",
  importance: "normal",
  category: "content",
  title: "새 알림",
  body: "확인할 새 알림이 있습니다.",
  tag: "notification-category:content:018f3f16-40c7-7d25-b2c3-abcdef012345",
};
const messagePayload = {
  type: "message",
  conversationId: "018f3f17-40c7-7d25-b2c3-abcdef012345",
  messageId: "018f3f18-40c7-7d25-b2c3-abcdef012345",
  deliveryId: "018f3f19-40c7-7d25-b2c3-abcdef012345",
  title: "홍길동",
  body: "도서관 앞이야",
};
const validClickData = {
  notificationId: validPayload.notificationId,
  deliveryIds: [validPayload.deliveryId],
  count: 1,
};

const IOS_USER_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const ANDROID_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36";

function loadPushWorker(
  clients: object[] = [],
  {
    badging = true,
    userAgent = ANDROID_USER_AGENT,
    stacksSameTag = false,
  }: {
    badging?: boolean;
    userAgent?: string;
    // iOS는 같은 tag로 다시 띄운 카드를 교체하지 않고 하나 더 쌓는다.
    stacksSameTag?: boolean;
  } = {},
) {
  const listeners = new Map<string, WorkerListener>();
  const notifications: {
    title: string;
    body?: string;
    data: Record<string, unknown>;
    tag: string;
    // 테스트가 미리 넣어 두는 카드는 닫을 일이 없다.
    close?: () => void;
  }[] = [];
  // 필터 없는 호출은 지금 떠 있는 카드 전부를 준다 — 뱃지 합계가 그 경로를 쓴다.
  const getNotifications = vi.fn((filter?: { tag: string }) =>
    Promise.resolve(
      filter
        ? notifications.filter((item) => item.tag === filter.tag)
        : [...notifications],
    ),
  );
  const showNotification = vi.fn(
    (
      title: string,
      options: { body?: string; data: Record<string, unknown>; tag: string },
    ) => {
      const existingIndex = notifications.findIndex(
        (item) => item.tag === options.tag,
      );
      const notification = {
        title,
        body: options.body,
        data: options.data,
        tag: options.tag,
        close() {
          const index = notifications.indexOf(notification);
          if (index !== -1) notifications.splice(index, 1);
        },
      };
      if (existingIndex === -1 || stacksSameTag)
        notifications.push(notification);
      else notifications[existingIndex] = notification;
      return Promise.resolve();
    },
  );
  const matchAll = vi.fn(() => Promise.resolve(clients));
  const openWindow = vi.fn(() => Promise.resolve());
  const setAppBadge = vi.fn(() => Promise.resolve());
  const clearAppBadge = vi.fn(() => Promise.resolve());
  const subscribe = vi.fn(() => Promise.resolve({}));
  const source = readFileSync(
    resolve(process.cwd(), "public/push-sw.js"),
    "utf8",
  );

  runInNewContext(source, {
    URL,
    MessageChannel,
    setTimeout,
    clearTimeout,
    self: {
      location: { origin: "https://kmla.example" },
      // 데스크톱 Firefox처럼 Badging API가 없는 환경도 정상 경로다.
      navigator: badging
        ? { userAgent, setAppBadge, clearAppBadge }
        : { userAgent },
      registration: {
        getNotifications,
        showNotification,
        pushManager: { subscribe },
      },
      clients: { matchAll, openWindow },
      addEventListener(type: string, listener: WorkerListener) {
        listeners.set(type, listener);
      },
    },
  });

  async function dispatch(type: string, event: Record<string, unknown>) {
    let pending: Promise<unknown> | undefined;
    listeners.get(type)?.({
      ...event,
      waitUntil(promise: Promise<unknown>) {
        pending = promise;
      },
    });
    await pending;
  }

  return {
    clearAppBadge,
    dispatch,
    matchAll,
    notifications,
    openWindow,
    setAppBadge,
    showNotification,
    subscribe,
  };
}

describe("public push service worker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // iOS는 카드의 navigate URL이 있으면 notificationclick 없이 그 주소로 앱을 직접 연다. 스크립트가
  // 만든 이동이 아니라서 OS 뒤로가기가 그 밑의 화면을 건너뛰지 않는다.
  it("carries on every card the address its click opens", async () => {
    const worker = loadPushWorker();
    const second = {
      ...validPayload,
      notificationId: "018f3f1a-40c7-7d25-b2c3-abcdef012345",
      deliveryId: "018f3f1b-40c7-7d25-b2c3-abcdef012345",
    };

    await worker.dispatch("push", { data: { json: () => validPayload } });
    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "새 알림",
      expect.objectContaining({
        navigate: `https://kmla.example/noti/open/${validPayload.notificationId}`,
      }),
    );

    await worker.dispatch("push", { data: { json: () => second } });
    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "콘텐츠 알림 2개",
      expect.objectContaining({ navigate: "https://kmla.example/noti" }),
    );

    await worker.dispatch("push", { data: { json: () => messagePayload } });
    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "홍길동",
      expect.objectContaining({
        navigate: `https://kmla.example/messenger/${messagePayload.conversationId}`,
      }),
    );

    await worker.dispatch("push", {
      data: {
        json: () => ({
          ...messagePayload,
          type: "message-deleted",
          deliveryId: "018f3f1c-40c7-7d25-b2c3-abcdef012345",
          body: "삭제된 메시지입니다.",
        }),
      },
    });
    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "홍길동",
      expect.objectContaining({
        navigate: `https://kmla.example/messenger/${messagePayload.conversationId}`,
      }),
    );

    await worker.dispatch("push", { data: undefined });
    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "새 알림",
      expect.objectContaining({ navigate: "https://kmla.example/noti" }),
    );
  });

  it("shows a message push on one card per conversation and re-alerts on the next message", async () => {
    const worker = loadPushWorker();

    await worker.dispatch("push", { data: { json: () => messagePayload } });
    await worker.dispatch("push", {
      data: {
        json: () => ({
          ...messagePayload,
          messageId: "018f3f1a-40c7-7d25-b2c3-abcdef012345",
          deliveryId: "018f3f1b-40c7-7d25-b2c3-abcdef012345",
          body: "어디야?",
        }),
      },
    });

    expect(worker.showNotification).toHaveBeenLastCalledWith("홍길동", {
      body: "어디야?",
      icon: "/pwa-192x192.png",
      badge: "/badge-96x96.png",
      lang: "ko",
      tag: `message:${messagePayload.conversationId}`,
      renotify: true,
      data: {
        conversationId: messagePayload.conversationId,
        deliveryId: "018f3f1b-40c7-7d25-b2c3-abcdef012345",
        messageId: "018f3f1a-40c7-7d25-b2c3-abcdef012345",
      },
      navigate: `https://kmla.example/messenger/${messagePayload.conversationId}`,
    });
    expect(worker.notifications).toHaveLength(1);
    // 메시지 카드는 대화마다 하나로 센다.
    expect(worker.setAppBadge).toHaveBeenLastCalledWith(1);
  });

  it("shows a repeated message delivery again quietly and rejects a message push with extra fields", async () => {
    const worker = loadPushWorker();

    await worker.dispatch("push", { data: { json: () => messagePayload } });
    await worker.dispatch("push", { data: { json: () => messagePayload } });
    // 카드를 띄우지 않으면 브라우저가 기본 카드를 대신 띄운다. 다시 울리지는 않는다.
    expect(worker.showNotification).toHaveBeenCalledTimes(2);
    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "홍길동",
      expect.objectContaining({ renotify: false }),
    );

    await worker.dispatch("push", {
      data: {
        json: () => ({ ...messagePayload, url: "https://evil.example" }),
      },
    });
    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "새 알림",
      expect.objectContaining({ tag: "notification-inbox" }),
    );
  });

  it("rewrites the card of a deleted message quietly and skips a dismissed one only when another card shows", async () => {
    const worker = loadPushWorker();
    const deleted = {
      ...messagePayload,
      type: "message-deleted",
      deliveryId: "018f3f1c-40c7-7d25-b2c3-abcdef012345",
      body: "삭제된 메시지입니다.",
    };
    const quietDeleted = expect.objectContaining({
      body: "삭제된 메시지입니다.",
      tag: `message:${messagePayload.conversationId}`,
      renotify: false,
      silent: true,
    });

    // 카드를 치웠어도 띄운다. 아무것도 띄우지 않으면 브라우저가 기본 카드를 대신 띄운다.
    await worker.dispatch("push", { data: { json: () => deleted } });
    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "홍길동",
      quietDeleted,
    );

    await worker.dispatch("push", { data: { json: () => messagePayload } });
    await worker.dispatch("push", { data: { json: () => deleted } });
    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "홍길동",
      quietDeleted,
    );
    expect(worker.notifications).toHaveLength(1);

    // 카드가 그 뒤 다른 메시지로 바뀌었으면 그 카드를 그대로 조용히 다시 띄운다.
    const newer = {
      ...messagePayload,
      messageId: "018f3f1d-40c7-7d25-b2c3-abcdef012345",
      deliveryId: "018f3f1e-40c7-7d25-b2c3-abcdef012345",
      body: "새 메시지",
    };
    await worker.dispatch("push", { data: { json: () => newer } });
    await worker.dispatch("push", { data: { json: () => deleted } });
    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "홍길동",
      expect.objectContaining({
        body: "새 메시지",
        renotify: false,
        silent: true,
        data: {
          conversationId: newer.conversationId,
          deliveryId: newer.deliveryId,
          messageId: newer.messageId,
        },
      }),
    );
  });

  it("measures message bodies in code points like the server does", async () => {
    const worker = loadPushWorker();
    // 이모지 240개는 code point로 240자, UTF-16으로는 480자다.
    const body = "😀".repeat(240);

    await worker.dispatch("push", {
      data: { json: () => ({ ...messagePayload, body }) },
    });

    expect(worker.showNotification).toHaveBeenCalledWith(
      "홍길동",
      expect.objectContaining({ body }),
    );
  });

  it("opens the conversation from a message card", async () => {
    const worker = loadPushWorker();

    await worker.dispatch("notificationclick", {
      notification: {
        close: vi.fn(),
        data: {
          conversationId: messagePayload.conversationId,
          deliveryId: messagePayload.deliveryId,
        },
      },
    });

    expect(worker.openWindow).toHaveBeenCalledWith(
      `/messenger/${messagePayload.conversationId}`,
    );
  });

  it("shows a validated push with fixed local assets and stable identifiers", async () => {
    const worker = loadPushWorker();

    await worker.dispatch("push", {
      data: { json: () => validPayload },
    });

    expect(worker.showNotification).toHaveBeenCalledWith("새 알림", {
      body: "확인할 새 알림이 있습니다.",
      icon: "/pwa-192x192.png",
      badge: "/badge-96x96.png",
      lang: "ko",
      tag: validPayload.tag,
      renotify: false,
      data: {
        notificationId: validPayload.notificationId,
        notificationIds: [validPayload.notificationId],
        deliveryIds: [validPayload.deliveryId],
        count: 1,
      },
      navigate: `https://kmla.example/noti/open/${validPayload.notificationId}`,
    });
  });

  // 답글 집계 알림은 서버에서 한 알림으로 모이고 Push만 답글마다 나간다(기능 명세 §14.9).
  it("opens a category card whose deliveries all belong to one notification as that notification", async () => {
    const worker = loadPushWorker();
    await worker.dispatch("push", { data: { json: () => validPayload } });
    await worker.dispatch("push", {
      data: {
        json: () => ({
          ...validPayload,
          deliveryId: "028f3f15-40c7-7d25-b2c3-abcdef012345",
          title: "박영희",
          body: "내 댓글에 새 답글이 등록되었습니다.",
        }),
      },
    });

    expect(worker.notifications).toHaveLength(1);
    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "박영희",
      expect.objectContaining({
        body: "내 댓글에 새 답글이 등록되었습니다.",
        renotify: true,
        navigate: `https://kmla.example/noti/open/${validPayload.notificationId}`,
      }),
    );
    expect(worker.setAppBadge).toHaveBeenLastCalledWith(1);

    await worker.dispatch("notificationclick", {
      notification: { close: vi.fn(), data: worker.notifications[0]?.data },
    });
    expect(worker.openWindow).toHaveBeenCalledWith(
      `/noti/open/${validPayload.notificationId}`,
    );
  });

  it("keeps grouping a card shown before it recorded its notifications", async () => {
    const worker = loadPushWorker();
    worker.notifications.push({
      title: "콘텐츠 알림 2개",
      body: "새 알림 — 확인할 새 알림이 있습니다.",
      tag: validPayload.tag,
      data: {
        notificationId: validPayload.notificationId,
        deliveryIds: [
          "038f3f15-40c7-7d25-b2c3-abcdef012345",
          "048f3f15-40c7-7d25-b2c3-abcdef012345",
        ],
        count: 2,
      },
    });

    await worker.dispatch("push", { data: { json: () => validPayload } });

    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "콘텐츠 알림 3개",
      expect.objectContaining({ navigate: "https://kmla.example/noti" }),
    );
  });

  it("shows every iOS push on its own card that opens its own notification", async () => {
    const worker = loadPushWorker([], {
      userAgent: IOS_USER_AGENT,
      stacksSameTag: true,
    });
    const second = {
      ...validPayload,
      notificationId: "028f3f14-9b9a-7c1d-a1b2-0123456789ab",
      deliveryId: "028f3f15-40c7-7d25-b2c3-abcdef012345",
      title: "민버스 아일랜드",
      body: "익명: 엄",
    };

    await worker.dispatch("push", { data: { json: () => validPayload } });
    await worker.dispatch("push", { data: { json: () => second } });

    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "민버스 아일랜드",
      expect.objectContaining({
        body: "익명: 엄",
        tag: `${validPayload.tag}:${second.notificationId}`,
        navigate: `https://kmla.example/noti/open/${second.notificationId}`,
      }),
    );
    expect(worker.notifications.map((card) => card.data.count)).toEqual([1, 1]);
    expect(worker.setAppBadge).toHaveBeenLastCalledWith(2);
  });

  it("treats iPadOS, which reports a Mac, like iOS", async () => {
    const worker = loadPushWorker([], {
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15",
      stacksSameTag: true,
    });

    await worker.dispatch("push", { data: { json: () => validPayload } });
    await worker.dispatch("push", {
      data: {
        json: () => ({
          ...validPayload,
          notificationId: "028f3f14-9b9a-7c1d-a1b2-0123456789ab",
          deliveryId: "028f3f15-40c7-7d25-b2c3-abcdef012345",
        }),
      },
    });

    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "새 알림",
      expect.objectContaining({
        navigate:
          "https://kmla.example/noti/open/028f3f14-9b9a-7c1d-a1b2-0123456789ab",
      }),
    );
  });

  // iPadOS와 구분할 수 없어 macOS Safari도 iOS 경로를 탄다. 그곳이 같은 tag 카드를 교체해도 이전
  // 알림이 사라지지 않아야 한다.
  it("keeps every notification on a WebKit platform that replaces same-tag cards", async () => {
    const worker = loadPushWorker([], {
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15",
    });
    const second = {
      ...validPayload,
      notificationId: "028f3f14-9b9a-7c1d-a1b2-0123456789ab",
      deliveryId: "028f3f15-40c7-7d25-b2c3-abcdef012345",
    };

    await worker.dispatch("push", { data: { json: () => validPayload } });
    await worker.dispatch("push", { data: { json: () => second } });
    // 같은 알림의 다음 Push(답글 집계)는 그 알림의 카드를 바꾼다.
    await worker.dispatch("push", {
      data: {
        json: () => ({
          ...second,
          deliveryId: "038f3f15-40c7-7d25-b2c3-abcdef012345",
        }),
      },
    });

    expect(
      worker.notifications.map((card) => card.data.notificationId),
    ).toEqual([validPayload.notificationId, second.notificationId]);
    expect(
      worker.notifications.every((card) =>
        card.tag.startsWith(`${validPayload.tag}:`),
      ),
    ).toBe(true);
    expect(worker.setAppBadge).toHaveBeenLastCalledWith(2);
  });

  it("treats Chrome on iOS like iOS", async () => {
    const worker = loadPushWorker([], {
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0.0.0 Mobile/15E148 Safari/604.1",
      stacksSameTag: true,
    });
    const second = {
      ...validPayload,
      notificationId: "028f3f14-9b9a-7c1d-a1b2-0123456789ab",
      deliveryId: "028f3f15-40c7-7d25-b2c3-abcdef012345",
    };

    await worker.dispatch("push", { data: { json: () => validPayload } });
    await worker.dispatch("push", { data: { json: () => second } });

    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "새 알림",
      expect.objectContaining({
        navigate: `https://kmla.example/noti/open/${second.notificationId}`,
      }),
    );
  });

  /**
   * 카드를 띄우지 않은 push는 브라우저가 기본 카드를 대신 띄우거나 WebKit이 구독을 끊는다. iOS는 같은
   * tag로 다시 띄우면 한 장 더 쌓으므로, 그 카드를 닫고 다시 띄운다.
   */
  it("shows a repeated delivery's card again quietly on iOS without stacking another", async () => {
    const worker = loadPushWorker([], {
      userAgent: IOS_USER_AGENT,
      stacksSameTag: true,
    });
    const second = {
      ...validPayload,
      notificationId: "028f3f14-9b9a-7c1d-a1b2-0123456789ab",
      deliveryId: "028f3f15-40c7-7d25-b2c3-abcdef012345",
    };

    await worker.dispatch("push", { data: { json: () => validPayload } });
    await worker.dispatch("push", { data: { json: () => second } });
    await worker.dispatch("push", { data: { json: () => second } });

    expect(worker.showNotification).toHaveBeenCalledTimes(3);
    expect(worker.showNotification).toHaveBeenLastCalledWith(
      second.title,
      expect.objectContaining({
        renotify: false,
        silent: true,
        navigate: `https://kmla.example/noti/open/${second.notificationId}`,
      }),
    );
    expect(worker.notifications).toHaveLength(2);
  });

  it("counts iOS cards of one aggregated notification once in the app badge", async () => {
    const worker = loadPushWorker([], {
      userAgent: IOS_USER_AGENT,
      stacksSameTag: true,
    });

    await worker.dispatch("push", { data: { json: () => validPayload } });
    await worker.dispatch("push", {
      data: {
        json: () => ({
          ...validPayload,
          deliveryId: "028f3f15-40c7-7d25-b2c3-abcdef012345",
        }),
      },
    });

    expect(worker.notifications).toHaveLength(2);
    expect(worker.setAppBadge).toHaveBeenLastCalledWith(1);
  });

  it("replaces normal notifications by category and opens grouped cards in the inbox", async () => {
    const worker = loadPushWorker();
    await worker.dispatch("push", { data: { json: () => validPayload } });
    await worker.dispatch("push", {
      data: {
        json: () => ({
          ...validPayload,
          notificationId: "028f3f14-9b9a-7c1d-a1b2-0123456789ab",
          deliveryId: "028f3f15-40c7-7d25-b2c3-abcdef012345",
          title: "또 다른 알림",
        }),
      },
    });

    expect(worker.notifications).toHaveLength(1);
    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "콘텐츠 알림 2개",
      expect.objectContaining({
        body: "또 다른 알림 — 확인할 새 알림이 있습니다.",
        renotify: true,
        data: expect.objectContaining({ count: 2 }),
      }),
    );

    await worker.dispatch("notificationclick", {
      notification: {
        close: vi.fn(),
        data: worker.notifications[0]?.data,
      },
    });
    expect(worker.openWindow).toHaveBeenCalledWith("/noti");
  });

  it("replaces a poke card with the latest poke without counting and opens it", async () => {
    const pokeTag =
      "notification-category:poke:018f3f16-40c7-7d25-b2c3-abcdef012345";
    const worker = loadPushWorker();
    const poke = {
      ...validPayload,
      category: "poke",
      tag: pokeTag,
      title: "콕 찌르기",
      body: "김철수님이 회원님을 콕 찔렀습니다.",
    };
    await worker.dispatch("push", { data: { json: () => poke } });
    await worker.dispatch("push", {
      data: {
        json: () => ({
          ...poke,
          deliveryId: "028f3f15-40c7-7d25-b2c3-abcdef012345",
          body: "박영희님 외 1명이 회원님을 푹 찔렀습니다.",
        }),
      },
    });

    expect(worker.notifications).toHaveLength(1);
    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "콕 찌르기",
      expect.objectContaining({
        body: "박영희님 외 1명이 회원님을 푹 찔렀습니다.",
        renotify: true,
        tag: pokeTag,
        data: {
          notificationId: poke.notificationId,
          notificationIds: [poke.notificationId],
          deliveryIds: ["028f3f15-40c7-7d25-b2c3-abcdef012345"],
          count: 1,
        },
        navigate: `https://kmla.example/noti/open/${poke.notificationId}`,
      }),
    );

    await worker.dispatch("notificationclick", {
      notification: { close: vi.fn(), data: worker.notifications[0]?.data },
    });
    expect(worker.openWindow).toHaveBeenCalledWith(
      `/noti/open/${poke.notificationId}`,
    );
  });

  it("does not increment a category card for an out-of-order repeated delivery", async () => {
    const worker = loadPushWorker();
    await worker.dispatch("push", { data: { json: () => validPayload } });
    const secondPayload = {
      ...validPayload,
      notificationId: "028f3f14-9b9a-7c1d-a1b2-0123456789ab",
      deliveryId: "028f3f15-40c7-7d25-b2c3-abcdef012345",
      title: "또 다른 알림",
    };
    await worker.dispatch("push", { data: { json: () => secondPayload } });
    await worker.dispatch("push", { data: { json: () => validPayload } });

    // 카드를 띄우지 않으면 브라우저가 기본 카드를 대신 띄운다. 떠 있던 카드를 그대로 조용히 다시 띄운다.
    expect(worker.showNotification).toHaveBeenCalledTimes(3);
    expect(worker.showNotification).toHaveBeenLastCalledWith(
      "콘텐츠 알림 2개",
      expect.objectContaining({
        body: "또 다른 알림 — 확인할 새 알림이 있습니다.",
        data: expect.objectContaining({ count: 2 }),
        renotify: false,
        silent: true,
        navigate: "https://kmla.example/noti",
      }),
    );
    expect(worker.notifications).toHaveLength(1);
  });

  it("serializes concurrent pushes before updating a category card", async () => {
    const worker = loadPushWorker();
    const secondPayload = {
      ...validPayload,
      notificationId: "028f3f14-9b9a-7c1d-a1b2-0123456789ab",
      deliveryId: "028f3f15-40c7-7d25-b2c3-abcdef012345",
    };

    await Promise.all([
      worker.dispatch("push", { data: { json: () => validPayload } }),
      worker.dispatch("push", { data: { json: () => secondPayload } }),
    ]);

    expect(worker.notifications).toHaveLength(1);
    expect(worker.notifications[0]?.data).toMatchObject({ count: 2 });
  });

  it("keeps category cards separate between browser subscriptions", async () => {
    const worker = loadPushWorker();
    const otherSubscription = {
      ...validPayload,
      notificationId: "028f3f14-9b9a-7c1d-a1b2-0123456789ab",
      deliveryId: "028f3f15-40c7-7d25-b2c3-abcdef012345",
      groupingKey: "028f3f16-40c7-7d25-b2c3-abcdef012345",
      tag: "notification-category:content:028f3f16-40c7-7d25-b2c3-abcdef012345",
    };

    await worker.dispatch("push", { data: { json: () => validPayload } });
    await worker.dispatch("push", {
      data: { json: () => otherSubscription },
    });

    expect(worker.notifications).toHaveLength(2);
  });

  it("keeps high importance notifications on unique tags", async () => {
    const worker = loadPushWorker();
    const highPayload = {
      ...validPayload,
      importance: "high",
      category: "account",
      tag: `notification:${validPayload.notificationId}`,
    };

    await worker.dispatch("push", { data: { json: () => highPayload } });

    expect(worker.showNotification).toHaveBeenCalledWith(
      "새 알림",
      expect.objectContaining({ tag: highPayload.tag, renotify: false }),
    );
  });

  it.each([
    ["missing data", undefined],
    [
      "invalid JSON",
      {
        json: () => {
          throw new Error("invalid");
        },
      },
    ],
    ["non-object payload", { json: () => "payload" }],
    [
      "invalid notification ID",
      { json: () => ({ ...validPayload, notificationId: "1" }) },
    ],
    [
      "invalid grouping key",
      { json: () => ({ ...validPayload, groupingKey: "1" }) },
    ],
    ["blank title", { json: () => ({ ...validPayload, title: " " }) }],
    [
      "unstable notification tag",
      { json: () => ({ ...validPayload, tag: "notification:other" }) },
    ],
    [
      "unknown importance",
      { json: () => ({ ...validPayload, importance: "urgent" }) },
    ],
    [
      "unknown category",
      { json: () => ({ ...validPayload, category: "unknown" }) },
    ],
    [
      "arbitrary URL field",
      { json: () => ({ ...validPayload, url: "https://evil.example" }) },
    ],
  ])("shows only an inbox card for %s", async (_case, data) => {
    const worker = loadPushWorker();

    await worker.dispatch("push", { data });

    expect(worker.showNotification).toHaveBeenCalledOnce();
    expect(worker.showNotification).toHaveBeenCalledWith(
      "새 알림",
      expect.objectContaining({
        tag: "notification-inbox",
        data: { inbox: true },
      }),
    );
  });

  it("re-alerts and counts the inbox card toward the app badge", async () => {
    const worker = loadPushWorker();

    await worker.dispatch("push", { data: undefined });

    expect(worker.showNotification).toHaveBeenCalledWith(
      "새 알림",
      expect.objectContaining({ renotify: true }),
    );
    expect(worker.setAppBadge).toHaveBeenCalledWith(1);
  });

  it("accepts a title as long as the server allows", async () => {
    const worker = loadPushWorker();
    const title = "가".repeat(160);

    await worker.dispatch("push", {
      data: { json: () => ({ ...validPayload, title }) },
    });

    expect(worker.showNotification).toHaveBeenCalledWith(
      title,
      expect.objectContaining({ tag: validPayload.tag }),
    );
  });

  it("counts notification title length in code points like the server", async () => {
    const worker = loadPushWorker();
    // 이모지 160개는 code point로 160자, UTF-16으로는 320자다.
    const title = "😀".repeat(160);

    await worker.dispatch("push", {
      data: { json: () => ({ ...validPayload, title }) },
    });

    expect(worker.showNotification).toHaveBeenCalledWith(
      title,
      expect.objectContaining({ tag: validPayload.tag }),
    );
  });

  it("opens the inbox from an inbox card", async () => {
    const worker = loadPushWorker();

    await worker.dispatch("notificationclick", {
      notification: { close: vi.fn(), data: { inbox: true } },
    });

    expect(worker.openWindow).toHaveBeenCalledWith("/noti");
  });

  it("opens a new window when the app window refuses to navigate", async () => {
    const worker = loadPushWorker([
      {
        url: "https://kmla.example/groups/1",
        focus: vi.fn(() => Promise.resolve()),
        navigate: vi.fn(() => Promise.reject(new TypeError("not controlled"))),
      },
    ]);

    await worker.dispatch("notificationclick", {
      notification: { close: vi.fn(), data: validClickData },
    });

    expect(worker.openWindow).toHaveBeenCalledWith(
      `/noti/open/${validPayload.notificationId}`,
    );
  });

  it("prefers a visible app window over a hidden one", async () => {
    const hidden = {
      url: "https://kmla.example/a",
      visibilityState: "hidden",
      focus: vi.fn(() => Promise.resolve()),
      navigate: vi.fn(() => Promise.resolve()),
    };
    const visible = {
      ...hidden,
      url: "https://kmla.example/b",
      visibilityState: "visible",
      focus: vi.fn(() => Promise.resolve()),
      navigate: vi.fn(() => Promise.resolve()),
    };
    const worker = loadPushWorker([hidden, visible]);

    await worker.dispatch("notificationclick", {
      notification: { close: vi.fn(), data: validClickData },
    });

    expect(visible.navigate).toHaveBeenCalledOnce();
    expect(hidden.navigate).not.toHaveBeenCalled();
  });

  it("focuses and navigates an existing app window to the local resolver", async () => {
    const order: string[] = [];
    const appClient = {
      url: "https://kmla.example/groups/1",
      focus: vi.fn(() => {
        order.push("focus");
        return Promise.resolve();
      }),
      navigate: vi.fn((url: string) => {
        order.push(`navigate:${url}`);
        return Promise.resolve();
      }),
    };
    const worker = loadPushWorker([appClient]);
    const close = vi.fn();

    await worker.dispatch("notificationclick", {
      notification: { close, data: validClickData },
    });

    expect(close).toHaveBeenCalledOnce();
    expect(order).toEqual([
      "focus",
      `navigate:https://kmla.example/noti/open/${validPayload.notificationId}`,
    ]);
    expect(worker.openWindow).not.toHaveBeenCalled();
  });

  it("lets an app window move by itself instead of reloading it", async () => {
    const appClient = {
      url: "https://kmla.example/groups/1",
      focus: vi.fn(() => Promise.resolve()),
      navigate: vi.fn(() => Promise.resolve()),
      postMessage: vi.fn(
        (
          _message: unknown,
          [port]: { postMessage: (value: string) => void }[],
        ) => port.postMessage("navigated"),
      ),
    };
    const worker = loadPushWorker([appClient]);

    await worker.dispatch("notificationclick", {
      notification: { close: vi.fn(), data: validClickData },
    });

    expect(appClient.postMessage).toHaveBeenCalledWith(
      {
        type: "navigate",
        path: `/noti/open/${validPayload.notificationId}`,
      },
      // 포트 배열은 워커 쪽 realm에서 만들어져 `expect.any(Array)`에 걸리지 않는다.
      expect.anything(),
    );
    expect(appClient.navigate).not.toHaveBeenCalled();
  });

  it("opens the local resolver when no app window exists", async () => {
    const worker = loadPushWorker([
      {
        url: "https://other.example/",
        focus: vi.fn(),
        navigate: vi.fn(),
      },
    ]);

    await worker.dispatch("notificationclick", {
      notification: { close: vi.fn(), data: validClickData },
    });

    expect(worker.matchAll).toHaveBeenCalledWith({
      type: "window",
      includeUncontrolled: true,
    });
    expect(worker.openWindow).toHaveBeenCalledWith(
      `/noti/open/${validPayload.notificationId}`,
    );
  });

  it("counts every shown card into the app icon badge", async () => {
    const worker = loadPushWorker();

    await worker.dispatch("push", { data: { json: () => validPayload } });
    expect(worker.setAppBadge).toHaveBeenLastCalledWith(1);

    // 같은 카테고리라 카드는 하나로 합쳐지지만 뱃지는 알림 수를 센다.
    await worker.dispatch("push", {
      data: {
        json: () => ({
          ...validPayload,
          notificationId: "028f3f14-9b9a-7c1d-a1b2-0123456789ab",
          deliveryId: "028f3f15-40c7-7d25-b2c3-abcdef012345",
        }),
      },
    });
    expect(worker.notifications).toHaveLength(1);
    expect(worker.setAppBadge).toHaveBeenLastCalledWith(2);
    expect(worker.clearAppBadge).not.toHaveBeenCalled();
  });

  it("clears the app icon badge once no card is left", async () => {
    const worker = loadPushWorker();
    await worker.dispatch("push", { data: { json: () => validPayload } });

    worker.notifications.length = 0;
    await worker.dispatch("notificationclose", {
      notification: { data: validClickData },
    });

    expect(worker.clearAppBadge).toHaveBeenCalledOnce();
  });

  it("does not fail a push when the browser has no Badging API", async () => {
    const worker = loadPushWorker([], { badging: false });

    await worker.dispatch("push", { data: { json: () => validPayload } });

    expect(worker.showNotification).toHaveBeenCalledOnce();
  });

  it("resubscribes with the previous options when the push subscription rotates", async () => {
    const worker = loadPushWorker();
    const options = { userVisibleOnly: true, applicationServerKey: "key" };

    await worker.dispatch("pushsubscriptionchange", {
      oldSubscription: { options },
    });

    expect(worker.subscribe).toHaveBeenCalledWith(options);
  });

  it("ignores a subscription change that carries no previous options", async () => {
    const worker = loadPushWorker();

    await worker.dispatch("pushsubscriptionchange", {
      oldSubscription: undefined,
    });

    expect(worker.subscribe).not.toHaveBeenCalled();
  });

  it("ignores click data that was not produced by a validated push", async () => {
    const appClient = {
      url: "https://kmla.example/home",
      visibilityState: "visible",
      focus: vi.fn(() => Promise.resolve()),
      navigate: vi.fn(() => Promise.resolve()),
      postMessage: vi.fn(),
    };
    const worker = loadPushWorker([appClient]);

    await worker.dispatch("notificationclick", {
      notification: {
        close: vi.fn(),
        data: { ...validClickData, notificationId: "../../admin" },
      },
    });

    expect(appClient.focus).not.toHaveBeenCalled();
    expect(appClient.navigate).not.toHaveBeenCalled();
    expect(appClient.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "navigate" }),
      expect.anything(),
    );
    expect(worker.openWindow).not.toHaveBeenCalled();
  });

  it("counts message cards once per conversation alongside notification cards", async () => {
    const worker = loadPushWorker();
    await worker.dispatch("push", { data: { json: () => validPayload } });
    await worker.dispatch("push", {
      data: {
        json: () => ({
          ...validPayload,
          notificationId: "028f3f14-9b9a-7c1d-a1b2-0123456789ab",
          deliveryId: "028f3f15-40c7-7d25-b2c3-abcdef012345",
        }),
      },
    });
    await worker.dispatch("push", { data: { json: () => messagePayload } });
    await worker.dispatch("push", {
      data: {
        json: () => ({
          ...messagePayload,
          messageId: "018f3f1a-40c7-7d25-b2c3-abcdef012345",
          deliveryId: "018f3f1b-40c7-7d25-b2c3-abcdef012345",
        }),
      },
    });
    expect(worker.setAppBadge).toHaveBeenLastCalledWith(3);

    const messageCard = worker.notifications.findIndex((item) =>
      item.tag.startsWith("message:"),
    );
    const [closed] = worker.notifications.splice(messageCard, 1);
    await worker.dispatch("notificationclose", {
      notification: { data: closed?.data },
    });
    expect(worker.setAppBadge).toHaveBeenLastCalledWith(2);
  });

  it("leaves the app icon badge to a visible app window", async () => {
    const appClient = {
      url: "https://kmla.example/home",
      visibilityState: "visible",
      postMessage: vi.fn(),
    };
    const worker = loadPushWorker([appClient]);

    await worker.dispatch("push", { data: { json: () => messagePayload } });
    await worker.dispatch("push", { data: { json: () => validPayload } });

    expect(worker.showNotification).toHaveBeenCalledTimes(2);
    expect(worker.setAppBadge).not.toHaveBeenCalled();
    expect(appClient.postMessage).not.toHaveBeenCalled();
  });

  it("tells hidden windows after it overwrites the app icon badge", async () => {
    const appClient = {
      url: "https://kmla.example/home",
      visibilityState: "hidden",
      postMessage: vi.fn(),
    };
    const worker = loadPushWorker([appClient]);

    await worker.dispatch("notificationclose", { notification: {} });

    expect(worker.clearAppBadge).toHaveBeenCalledOnce();
    expect(appClient.postMessage).toHaveBeenCalledWith({
      type: "app-badge-overwritten",
    });
  });
});

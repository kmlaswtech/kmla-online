/* global self */

const ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PUSH_KEYS = [
  "body",
  "category",
  "deliveryId",
  "groupingKey",
  "importance",
  "notificationId",
  "tag",
  "title",
];
const LEGACY_CLICK_KEYS = ["count", "deliveryIds", "notificationId"];
// 카드에 모인 서로 다른 알림. 이 키가 생기기 전에 띄운 카드에는 없다.
const CLICK_KEYS = [
  "count",
  "deliveryIds",
  "notificationId",
  "notificationIds",
];
const MESSAGE_PUSH_KEYS = [
  "body",
  "conversationId",
  "deliveryId",
  "messageId",
  "title",
  "type",
];
const MESSAGE_CLICK_KEYS = ["conversationId", "deliveryId"];
// 카드가 어느 메시지를 보이는지 함께 싣는다. 이 키가 생기기 전에 띄운 카드에는 없다.
const MESSAGE_CARD_KEYS = ["conversationId", "deliveryId", "messageId"];
const CATEGORIES = [
  "content",
  "timeline",
  "group",
  "account",
  "school",
  "moderation",
  "poke",
];
const IMPORTANCES = ["low", "normal", "high"];
const CATEGORY_TITLES = {
  content: "콘텐츠 알림",
  timeline: "타임라인 알림",
  group: "그룹 알림",
  account: "계정·권한 알림",
  school: "학교 기능 알림",
  moderation: "운영 조치 알림",
  poke: "콕 찌르기 알림",
};
// 콕 찌르기 카드는 누적 개수 없이 가장 최근 찌르기로 바꾼다(기능 명세 §14.14). 서버 알림이 이미 찌른
// 사람들을 하나로 모으고 있어, 카드에서 다시 세면 같은 사람을 여러 번 센다.
const LATEST_ONLY_CATEGORIES = ["poke"];

/**
 * 같은 tag로 다시 띄운 카드가 기존 카드를 교체하지 않고 하나 더 쌓이는 플랫폼인가(iOS·iPadOS의 WebKit).
 * 그런 곳에서 카테고리별로 누적하면 이전 카드는 그대로 남고, 새 카드는 `N개` 제목에 알림함 주소를 달고
 * 쌓여 어느 카드도 자기 알림을 열지 못한다. 그래서 알림마다 카드를 따로 띄우고 묶음은 OS 스택에 맡긴다.
 * iOS의 브라우저는 UA에 Chrome 계열 표시(`CriOS` 등)가 있어도 모두 WebKit이다. iPadOS는 Mac으로
 * 보고하고 서비스 워커에서는 터치 지원으로 가를 수도 없어, Chrome 계열이 아닌 WebKit 전부를 이쪽으로
 * 본다. 함께 걸리는 macOS Safari가 같은 tag 카드를 교체하더라도 카드의 tag가 알림마다 달라 이전 알림이
 * 남는다.
 */
function stacksSameTagCards() {
  const userAgent = self.navigator?.userAgent ?? "";
  if (/iPhone|iPad|iPod/.test(userAgent)) return true;
  return (
    /AppleWebKit/.test(userAgent) &&
    !/Chrome|Chromium|Edg|Android/.test(userAgent)
  );
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value, expected) {
  const keys = Object.keys(value).sort();
  return (
    keys.length === expected.length &&
    keys.every((key, index) => key === expected[index])
  );
}

// 서버는 제목과 본문을 code point 기준으로 자른다(`left(..., 240)`). `String.length`는 UTF-16 단위라
// 이모지가 많은 본문이 한도를 넘은 것으로 보인다.
function isBoundedCodePoints(value, maxLength) {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    [...value].length <= maxLength
  );
}

function isPushPayload(value) {
  if (!isRecord(value) || !hasExactKeys(value, PUSH_KEYS)) return false;
  const expectedTag =
    value.importance === "high"
      ? `notification:${value.notificationId}`
      : `notification-category:${value.category}:${value.groupingKey}`;
  return (
    ID_PATTERN.test(value.notificationId) &&
    ID_PATTERN.test(value.deliveryId) &&
    ID_PATTERN.test(value.groupingKey) &&
    IMPORTANCES.includes(value.importance) &&
    CATEGORIES.includes(value.category) &&
    // 서버 한도(`private.notification_push_content`)와 같고, 서버처럼 code point로 센다. 이름과
    // 게시물 제목에 이모지가 들어가면 UTF-16 길이는 한도를 넘을 수 있다.
    isBoundedCodePoints(value.title, 160) &&
    isBoundedCodePoints(value.body, 240) &&
    value.tag === expectedTag
  );
}

/**
 * 메시지 Push(알림 기술 설계 §11.4). 대화 ID만 믿고, 누르면 그 ID로 대화방 주소를 직접 만든다.
 * 대화방 loader가 접근 권한을 다시 확인한다.
 */
function isMessagePushPayload(value, type = "message") {
  return (
    isRecord(value) &&
    hasExactKeys(value, MESSAGE_PUSH_KEYS) &&
    value.type === type &&
    ID_PATTERN.test(value.conversationId) &&
    ID_PATTERN.test(value.messageId) &&
    ID_PATTERN.test(value.deliveryId) &&
    isBoundedCodePoints(value.title, 160) &&
    isBoundedCodePoints(value.body, 240)
  );
}

function isMessageClickData(value) {
  if (!isRecord(value)) return false;
  const withMessage = hasExactKeys(value, MESSAGE_CARD_KEYS);
  return (
    (withMessage || hasExactKeys(value, MESSAGE_CLICK_KEYS)) &&
    ID_PATTERN.test(value.conversationId) &&
    ID_PATTERN.test(value.deliveryId) &&
    (!withMessage || ID_PATTERN.test(value.messageId))
  );
}

/** 메시지 카드는 대화마다 하나다. 새 메시지와 삭제 Push가 같은 tag로 같은 카드를 바꾼다. */
/**
 * 카드를 누르면 열 주소. `notificationclick`이 여는 곳과 같아야 한다.
 *
 * iOS(Safari Declarative Web Push)는 이 값이 있으면 `notificationclick` 없이 앱을 직접 그 주소로 연다.
 * 그 이동은 스크립트가 만든 history entry가 아니라서 OS 스와이프 뒤로가기가 건너뛰지 않는다. 클릭에서
 * `openWindow`로 열면 iOS는 about:blank 웹뷰 위에 새 창을 띄우고, 앱이 깔아 둔 부모 화면은 사용자
 * 조작 없이 쌓였다는 이유로 건너뛰어 뒤로가기가 빈 화면으로 나간다. 이 옵션을 모르는 브라우저(Chrome)는
 * 무시하고 `notificationclick`으로 연다.
 */
function cardAddress(path) {
  return new URL(path, self.location.origin).href;
}

function findMessageCard(conversationId) {
  const tag = `message:${conversationId}`;
  return self.registration
    .getNotifications({ tag })
    .then((cards) => ({ tag, card: cards[0] }));
}

function showMessageCard(tag, title, { body, data, renotify, silent }) {
  return self.registration.showNotification(title, {
    body,
    icon: "/pwa-192x192.png",
    badge: "/badge-96x96.png",
    lang: "ko",
    tag,
    renotify,
    ...(silent ? { silent: true } : {}),
    data,
    navigate: cardAddress(`/messenger/${data.conversationId}`),
  });
}

/**
 * 같은 대화의 새 메시지는 대화별 카드 하나를 교체하고 다시 알린다. 대화방이 화면에 열려 있어도
 * 카드를 생략하지 않는다. `userVisibleOnly` 구독에서 생략하면 iOS가 구독을 끊을 수 있어 억제는 서버의
 * 발송 직전 확인만 맡는다. 홈 화면 숫자에는 대화마다 카드 하나로 센다(`syncAppBadge`).
 */
async function showMessagePush(payload) {
  const { tag, card } = await findMessageCard(payload.conversationId);
  // 같은 delivery가 다시 와도 카드는 띄운다. 아무것도 띄우지 않으면 브라우저가 기본 카드("백그라운드에서
  // 업데이트됨")를 대신 띄울 수 있다. 같은 카드를 조용히 다시 띄운다.
  const repeated =
    isMessageClickData(card?.data) &&
    card.data.deliveryId === payload.deliveryId;

  await showMessageCard(tag, payload.title, {
    body: payload.body,
    renotify: !repeated,
    data: {
      conversationId: payload.conversationId,
      deliveryId: payload.deliveryId,
      messageId: payload.messageId,
    },
  });
}

/**
 * 보낸 사람이 지운 메시지의 카드를 고쳐 쓴다(알림 기술 설계 §11.5). 서버는 이 기기에 마지막으로 보낸
 * 메시지가 지운 것일 때만 보내고, 제목·본문에 아직 안 읽은 다른 메시지나 `삭제된 메시지입니다.`를 싣는다.
 * 사용자가 카드를 치웠으면 다시 띄우지 않는 게 맞지만, `userVisibleOnly` 구독은 Push마다 이 앱의 카드가
 * 보여야 한다. 아무것도 없으면 브라우저가 "백그라운드에서 업데이트됨" 기본 카드를 대신 띄우거나 구독을 끊는다.
 * 그래서 이 앱의 다른 카드가 떠 있을 때만 생략하고, 하나도 없으면 소리 없이 띄운다.
 * WebKit은 떠 있는 카드를 보지 않고 Push마다 `showNotification`을 불렀는지만 세어, 부르지 않은 Push가
 * 몇 번 쌓이면 구독을 끊는다. 그래서 WebKit에서는 생략하는 대신 떠 있는 카드 한 장을 그대로 다시 띄운다.
 * 카드가 그사이 다른 메시지로 바뀌었으면(서버 확인 뒤의 경합) 그 카드를 그대로 조용히 다시 띄운다.
 */
async function rewriteDeletedMessageCard(payload) {
  const { tag, card } = await findMessageCard(payload.conversationId);
  if (!card) {
    const [other] = await self.registration.getNotifications();
    if (other) {
      if (stacksSameTagCards()) await reshowCard(other);
      return;
    }
  }
  const data = isMessageClickData(card?.data) ? card.data : null;
  const next =
    data?.messageId && data.messageId !== payload.messageId
      ? { title: card.title, body: card.body, data }
      : {
          title: payload.title,
          body: payload.body,
          data: {
            conversationId: payload.conversationId,
            deliveryId: data?.deliveryId ?? payload.deliveryId,
            messageId: payload.messageId,
          },
        };

  await showMessageCard(tag, next.title, {
    body: next.body,
    data: next.data,
    renotify: false,
    silent: true,
  });
}

// 검증을 통과하지 못한 Push에 띄우는 카드의 data. 내용은 믿을 수 없으니 아무것도 싣지 않고
// 누르면 알림함만 연다.
const INBOX_CARD_DATA = { inbox: true };

function isInboxCardData(value) {
  return (
    isRecord(value) && hasExactKeys(value, ["inbox"]) && value.inbox === true
  );
}

/**
 * `userVisibleOnly` 구독은 Push마다 카드를 띄워야 한다. 그냥 버리면 브라우저가 "백그라운드에서
 * 업데이트됨" 같은 기본 카드를 대신 띄우거나, 실제 알림이 아무 흔적 없이 사라진다. 형식이 어긋난
 * 경우(서버와 이 파일의 한도가 어긋나는 등)에도 무언가 왔다는 것은 알린다.
 */
async function showInboxCard() {
  await self.registration.showNotification("새 알림", {
    body: "새 알림이 있습니다. 알림함에서 확인해 주세요.",
    icon: "/pwa-192x192.png",
    badge: "/badge-96x96.png",
    lang: "ko",
    tag: "notification-inbox",
    // 같은 tag로 덮어쓰므로, 다시 알리지 않으면 두 번째부터는 아무 표시 없이 바뀐다.
    renotify: true,
    data: INBOX_CARD_DATA,
    navigate: cardAddress("/noti"),
  });
}

/** 카드를 누르면 열 경로. 이 앱이 띄운 카드가 아니면 null이다. */
function cardPath(data) {
  if (isInboxCardData(data)) return "/noti";
  if (isMessageClickData(data)) return `/messenger/${data.conversationId}`;
  if (isClickData(data)) {
    return opensInbox(data) ? "/noti" : `/noti/open/${data.notificationId}`;
  }
  return null;
}

/**
 * 떠 있는 카드 한 장을 내용 그대로 소리 없이 다시 띄운다. 새로 보일 것이 없는 Push에서도 WebKit에
 * `showNotification`을 불렀다고 답하기 위해서다. 같은 tag 카드를 쌓는 WebKit에서만 쓰므로 한 장으로
 * 남도록 먼저 닫는다.
 */
async function reshowCard(card) {
  card.close();
  await self.registration.showNotification(card.title, {
    body: card.body,
    icon: "/pwa-192x192.png",
    badge: "/badge-96x96.png",
    lang: "ko",
    tag: card.tag,
    renotify: false,
    silent: true,
    data: card.data,
    navigate: cardAddress(cardPath(card.data) ?? "/noti"),
  });
}

function isUniqueIdList(value) {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((id) => ID_PATTERN.test(id)) &&
    new Set(value).size === value.length
  );
}

function isClickData(value) {
  if (!isRecord(value)) return false;
  const withNotifications = hasExactKeys(value, CLICK_KEYS);
  if (!withNotifications && !hasExactKeys(value, LEGACY_CLICK_KEYS)) {
    return false;
  }
  return (
    ID_PATTERN.test(value.notificationId) &&
    isUniqueIdList(value.deliveryIds) &&
    Number.isSafeInteger(value.count) &&
    value.count === value.deliveryIds.length &&
    (!withNotifications ||
      (isUniqueIdList(value.notificationIds) &&
        value.notificationIds.includes(value.notificationId)))
  );
}

/**
 * 카드에 모인 서로 다른 알림. 답글 집계 알림은 Push가 답글마다 와도 알림은 하나다(기능 명세 §14.9).
 * 이 목록이 생기기 전에 띄운 카드는 몇 개의 알림인지 모르므로, 여러 건이었으면 delivery ID를 대신 세어
 * 계속 묶음으로 둔다.
 */
function cardNotificationIds(data) {
  if (data.notificationIds) return data.notificationIds;
  return data.count > 1 ? data.deliveryIds : [data.notificationId];
}

function opensInbox(data) {
  return cardNotificationIds(data).length > 1;
}

/** `app/features/app-shell/components/unread-badge-sync.tsx`와 같은 값이어야 한다. */
const APP_BADGE_OVERWRITTEN = "app-badge-overwritten";

/**
 * 홈 화면 아이콘 위의 숫자(Badging API).
 *
 * 앱이 떠 있을 때의 정답은 서버가 세는 안 읽은 수이고 그쪽은 앱이
 * (`app/shared/lib/app-badge.ts`) 쓴다. 여기서 세는 건 앱이 떠 있지 않은 동안 도착해 아직
 * 화면에 남아 있는 카드의 합이다 — 그 시간대에는 이쪽이 유일하게 아는 값이고, 앱이
 * 다시 열리면 게이트 로더가 곧바로 서버 값으로 덮는다. 앱 값이 알림과 메시지의 합이므로 메시지
 * 카드도 센다. 메시지 카드는 대화마다 하나로 교체되고 몇 통이 쌓였는지 싣지 않아 1로 센다.
 *
 * 보이는 창이 있으면 그 앱이 정답을 들고 있으므로 덮지 않는다. 덮었다가 되돌리면 메시지가 올
 * 때마다 숫자가 깜빡이고, 되돌리라는 메시지를 못 받은 창에서는 틀린 값이 남는다.
 *
 * 지원하지 않는 환경(데스크톱 Firefox 등)이 정상 경로에 있으므로 실패는 삼킨다. 뱃지는
 * 부가 정보라 이것 때문에 push 표시가 밀리면 안 된다.
 */
async function syncAppBadge() {
  const badging = self.navigator;
  if (!badging || typeof badging.setAppBadge !== "function") return;

  const windows = await listWindows();
  if (windows.some((client) => client.visibilityState === "visible")) return;

  try {
    const shown = await self.registration.getNotifications();
    // 알림 카드는 서로 다른 알림 수로 센다. iOS에서는 한 알림의 Push가 카드 여러 장으로 쌓일 수 있다.
    const notificationIds = new Set();
    let otherCards = 0;
    for (const notification of shown) {
      if (isClickData(notification.data)) {
        for (const id of cardNotificationIds(notification.data)) {
          notificationIds.add(id);
        }
      } else if (
        isInboxCardData(notification.data) ||
        isMessageClickData(notification.data)
      ) {
        otherCards += 1;
      }
    }
    const total = notificationIds.size + otherCards;
    if (total > 0) await badging.setAppBadge(total);
    else await badging.clearAppBadge();
  } catch {
    // 지원하지 않거나 권한이 없는 환경.
    return;
  }
  notifyAppBadgeOverwritten(windows);
}

async function listWindows() {
  try {
    return await self.clients.matchAll({
      type: "window",
      includeUncontrolled: true,
    });
  } catch {
    return [];
  }
}

/**
 * 숨은 창에 방금 뱃지를 카드 수로 덮었다고 알린다. 앱(`UnreadBadgeSync`)은 메시지를 합친
 * 서버 값을 들고 있지만 그 값이 바뀌지 않으면 다시 쓰지 않으므로, 알리지 않으면 카드를 쓸어 지우거나
 * push가 올 때마다 뱃지가 카드 수로 남는다.
 */
function notifyAppBadgeOverwritten(windows) {
  for (const client of windows) {
    try {
      client.postMessage({ type: APP_BADGE_OVERWRITTEN });
    } catch {
      // 닫히는 중인 창이면 다음 실행에서 앱이 다시 쓴다.
    }
  }
}

/**
 * 이미 받은 delivery가 다시 오면 그 카드를 소리 없이 다시 띄운다. `userVisibleOnly` 구독에서 아무것도
 * 띄우지 않으면 브라우저가 기본 카드("백그라운드에서 업데이트됨")를 대신 띄우거나 WebKit이 구독을 끊는다.
 * 같은 tag 카드를 교체하지 않고 쌓는 WebKit에서는 그 카드를 먼저 닫아 한 장으로 남긴다.
 */
async function showRepeatedCard(card, stacksSameTag) {
  if (stacksSameTag) card.close();
  await self.registration.showNotification(card.title, {
    body: card.body,
    icon: "/pwa-192x192.png",
    badge: "/badge-96x96.png",
    lang: "ko",
    tag: card.tag,
    renotify: false,
    silent: true,
    data: card.data,
    navigate: cardAddress(
      opensInbox(card.data)
        ? "/noti"
        : `/noti/open/${card.data.notificationId}`,
    ),
  });
}

async function showPush(data) {
  let payload;
  try {
    payload = data?.json();
  } catch {
    payload = undefined;
  }

  if (isMessagePushPayload(payload)) {
    await showMessagePush(payload);
    await syncAppBadge();
    return;
  }

  if (isMessagePushPayload(payload, "message-deleted")) {
    await rewriteDeletedMessageCard(payload);
    await syncAppBadge();
    return;
  }

  if (!isPushPayload(payload)) {
    await showInboxCard();
    await syncAppBadge();
    return;
  }

  const perNotification = stacksSameTagCards();
  // 카테고리 tag를 접두어로 남긴다. 앱이 접두어로 카드를 찾아 닫는다(콕 찌르기).
  const tag = perNotification
    ? `${payload.tag}:${payload.notificationId}`
    : payload.tag;
  const sameTagCards = await self.registration.getNotifications({ tag });
  // iOS에서는 같은 tag 카드가 여러 장일 수 있어, 재전달인지는 모든 카드에서 본다.
  const repeated = sameTagCards.find(
    (card) =>
      isClickData(card.data) &&
      card.data.deliveryIds.includes(payload.deliveryId),
  );
  if (repeated) {
    await showRepeatedCard(repeated, perNotification);
    await syncAppBadge();
    return;
  }
  const existing = sameTagCards[0];
  const existingData = isClickData(existing?.data) ? existing.data : null;

  const latestOnly =
    LATEST_ONLY_CATEGORIES.includes(payload.category) || perNotification;
  const previous = latestOnly || !existingData ? null : existingData;
  const deliveryIds = [...(previous?.deliveryIds ?? []), payload.deliveryId];
  const notificationIds = [
    ...(previous ? cardNotificationIds(previous) : []).filter(
      (id) => id !== payload.notificationId,
    ),
    payload.notificationId,
  ];
  const count = deliveryIds.length;
  const grouped = notificationIds.length > 1;

  await self.registration.showNotification(
    grouped
      ? `${CATEGORY_TITLES[payload.category]} ${notificationIds.length}개`
      : payload.title,
    {
      // 제목은 누가·어디서, 본문은 무슨 일이다(기능 명세 §14.13). 묶음 카드는 가장 최근 알림을 한 줄로
      // 보인다. 새 그룹 게시물 본문이 `작성자: 제목`이라 구분자로 쌍점을 쓰지 않는다.
      body: grouped ? `${payload.title} — ${payload.body}` : payload.body,
      icon: "/pwa-192x192.png",
      // Android 상태바는 컬러 아이콘이 아니라 알파 채널만 읽어 단색으로 칠한 실루엣을
      // 쓴다. 주지 않으면 브라우저 기본 도형이 대신 뜬다 — 잠금 화면에서 이 앱의
      // 알림이라는 걸 알아볼 수 있는 유일한 표시라 icon보다 이쪽이 더 중요하다.
      badge: "/badge-96x96.png",
      // 본문이 한국어다. 화면 낭독기가 알림을 읽을 때 언어를 못 고르면 자모가 영어
      // 음성으로 나온다.
      lang: "ko",
      tag,
      renotify: Boolean(existing) && payload.importance === "normal",
      data: {
        notificationId: payload.notificationId,
        notificationIds,
        deliveryIds,
        count,
      },
      navigate: cardAddress(
        grouped ? "/noti" : `/noti/open/${payload.notificationId}`,
      ),
    },
  );

  await syncAppBadge();
}

let pushQueue = Promise.resolve();

function enqueuePush(data) {
  const task = pushQueue.then(() => showPush(data));
  pushQueue = task.catch(() => undefined);
  return task;
}

/** 창 안의 앱(`use-service-worker-navigation`)에 이동을 부탁한다. 1초 안에 답하면 맡긴다. */
function askWindowToNavigate(client, path) {
  return new Promise((resolve) => {
    let timer;
    try {
      const channel = new MessageChannel();
      timer = setTimeout(() => resolve(false), 1000);
      channel.port1.onmessage = () => {
        clearTimeout(timer);
        resolve(true);
      };
      client.postMessage({ type: "navigate", path }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      resolve(false);
    }
  });
}

async function openNotification(data) {
  const path = cardPath(data);
  if (!path) return;

  const destination = new URL(path, self.location.origin).href;
  const windows = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  const appWindows = windows.filter((client) => {
    try {
      return new URL(client.url).origin === self.location.origin;
    } catch {
      return false;
    }
  });
  // 보이는 창을 먼저 쓴다. 숨은 탭을 고르면 앱이 열린 것처럼 보이지 않는다.
  const appWindow =
    appWindows.find((client) => client.visibilityState === "visible") ??
    appWindows[0];

  if (appWindow) {
    try {
      await appWindow.focus();
    } catch {
      // 포커스를 못 줘도 이동은 시도한다.
    }
    // 앱이 router로 옮겨 가면 창을 다시 불러오지 않는다. 답이 없으면 창을 그 주소로 연다.
    if (await askWindowToNavigate(appWindow, path)) return;
    // 이 워커가 제어하지 않는 창(업데이트 대기 중 등)에서는 navigate가 거부된다. 그때 카드는
    // 이미 닫혔으므로 새 창으로라도 열어야 탭이 허공에 사라지지 않는다.
    try {
      await appWindow.navigate(destination);
      return;
    } catch {
      // 아래에서 새 창을 연다.
    }
  }

  await self.clients.openWindow(path);
}

self.addEventListener("push", (event) => {
  event.waitUntil(enqueuePush(event.data));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    Promise.all([openNotification(event.notification.data), syncAppBadge()]),
  );
});

// 카드를 눌러서 여는 것과 쓸어서 지우는 것 모두 "이제 화면에 없다"는 뜻이다. 지운 쪽만
// 빼놓으면 앱을 열기 전까지 뱃지에 이미 치운 알림 수가 남는다.
self.addEventListener("notificationclose", (event) => {
  event.waitUntil(syncAppBadge());
});

/**
 * Push service가 구독을 갈아치우면 기존 endpoint는 죽는다. 다시 구독하지 않으면 사용자는
 * 알림 설정에 "켜짐"이 그대로 떠 있는 채로 알림만 조용히 끊긴다.
 *
 * 여기서는 브라우저 쪽 구독만 되살린다. 새 endpoint를 서버에 올리려면 로그인 세션이
 * 필요한데 서비스 워커에는 없다 — 그건 앱이 다음에 뜰 때
 * `resyncWebPushSubscription()`이 맡는다. 죽은 옛 endpoint는 전달 worker가 410을 받아
 * 정리한다.
 *
 * `oldSubscription.options`를 그대로 넘기는 이유는 VAPID 공개키 때문이다. 이 파일은
 * Vite가 빌드하지 않는 정적 파일이라 `import.meta.env`를 읽을 수 없고, 브라우저가 옛
 * 구독의 생성 옵션을 들고 있으므로 키를 다시 구할 필요가 없다.
 */
self.addEventListener("pushsubscriptionchange", (event) => {
  const options = event.oldSubscription?.options;
  if (!options) return;
  event.waitUntil(
    self.registration.pushManager.subscribe(options).catch(() => undefined),
  );
});

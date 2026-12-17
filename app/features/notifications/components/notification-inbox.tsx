import { BellIcon, CheckCheckIcon } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useState, type MouseEvent } from "react";
import { Link, useFetcher, useNavigate } from "react-router";

import { PageHeader } from "~/features/app-shell";
import { NotificationAvatar } from "~/features/notifications/components/notification-avatar";
import { NotificationPermissionCard } from "~/features/notifications/components/notification-permission-card";
import { showUnavailableNotification } from "~/features/notifications/components/unavailable-notification-toast";
import { invalidateOpenedNotification } from "~/features/notifications/data/cache";
import { resolveNotificationDestination } from "~/features/notifications/data/queries";
import {
  getNotificationMessage,
  groupNotifications,
} from "~/features/notifications/model/notifications";
import type {
  NotificationItem,
  NotificationPage,
} from "~/features/notifications/model/types";
// 배럴(`~/features/posts`)은 편집기와 Markdown 파서까지 끌고 온다. 그림 하나만 필요하다.
import { ReactionEmoji } from "~/features/posts/components/reaction/reaction-emoji";
import { RelativeTime } from "~/shared/components/relative-time";
import { Button } from "~/shared/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/shared/ui/empty";
import { Spinner } from "~/shared/ui/spinner";
import { formatDateTime } from "~/shared/lib/time";
import { cn } from "~/shared/lib/utils";

function isRead(item: NotificationItem): boolean {
  return Boolean(item.read_at);
}

function actorName(item: NotificationItem): string {
  if (item.actor_identity === "anonymous") return "익명";
  if (item.actor_identity === "staff") return "운영진";
  if (item.actor_identity === "system") return "KMLA Online";
  return item.actor_display_name || "탈퇴한 사용자";
}

/** 이름·그룹·시간을 잇는 가운뎃점. 눈으로 훑을 때만 필요하므로 낭독에서는 뺀다. */
function MetaDot() {
  return (
    <span aria-hidden="true" className="shrink-0 text-xs text-muted-foreground">
      ·
    </span>
  );
}

/**
 * 한 행은 이름·그룹·시간 한 줄과 본문 최대 세 줄이다. `title`은 DB가 만든 완결 문장이라 이름에 이어 붙이지 않고 위아래로 나눈다.
 * 그룹 이름은 새 그룹 게시물 알림의 `title`이 게시물 제목뿐이라 넣는다(그룹과 무관한 알림은 `group_name`이 비어 생략).
 */
function NotificationRow({
  item,
  forceRead,
}: {
  item: NotificationItem;
  forceRead: boolean;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [opening, setOpening] = useState(false);
  const unread = !forceRead && !isRead(item) && !opening;
  const landingPath = `/noti/open/${encodeURIComponent(item.id)}`;

  /**
   * 목적지를 여기서 풀고 곧장 간다. `/noti/open`은 앱 셸 밖이라 거쳐 가면 셸이 내려가고, 목적지 loader가
   * 게이트부터 다시 도는 동안 흰 화면이 남는다. 그 route는 Push처럼 앱 밖에서 들어오는 길에만 쓴다.
   * 목적지 RPC가 읽음 처리까지 하므로 따로 읽음 요청을 보내지 않는다.
   */
  const open = async (event: MouseEvent<HTMLAnchorElement>) => {
    // 새 탭·새 창으로 여는 손짓은 브라우저에 맡긴다.
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    if (opening) return;
    setOpening(true);

    let destination: string | null = null;
    try {
      destination = await resolveNotificationDestination(item.id);
    } catch {
      // 풀지 못했으면 착지 route가 재시도와 로그인 이동을 맡는다.
    }
    if (destination === null) {
      void navigate(landingPath);
      return;
    }
    if (destination === "/noti") showUnavailableNotification(item);
    // 목적지 loader보다 먼저 stale로 둬야 그 loader가 옛 그룹 목록을 쓰지 않는다.
    await invalidateOpenedNotification(queryClient);
    // 글이 지워졌거나 볼 수 없게 되면 목적지가 알림함 자신이다. 화면이 그대로 남으므로 눌림 표시를
    // 풀어야 다시 누를 수 있다. 같은 주소로의 이동은 알림함을 다시 읽어 읽음 표시도 맞춘다.
    await navigate(destination, { replace: destination === "/noti" });
    setOpening(false);
  };
  const name = actorName(item);
  const others = item.actor_count > 1 ? ` 외 ${item.actor_count - 1}명` : "";
  // 생성 타입은 RPC의 모든 열을 non-null로 적지만, 그룹과 무관한 알림은 실제로 비어서 온다.
  const groupName = item.group_name || null;

  return (
    <Link
      to={landingPath}
      aria-busy={opening || undefined}
      onClick={(event) => void open(event)}
      className={cn(
        "flex gap-3 px-4 py-3 transition-colors outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
        unread && "bg-primary/5 hover:bg-primary/10",
        opening && "bg-muted/50",
      )}
    >
      <NotificationAvatar item={item} name={name} />

      <span className="flex min-w-0 flex-1 flex-col justify-center">
        <span className="flex items-center gap-1.5">
          <span className="min-w-0 truncate text-sm font-semibold">
            {name}
            {others ? (
              <span className="font-normal text-muted-foreground">
                {others}
              </span>
            ) : null}
          </span>
          {groupName ? (
            <>
              <MetaDot />
              {/* 가운뎃점은 낭독에서 빠져, 이름과 그룹이 한 덩어리로 읽히지 않게 한다. */}
              <span className="sr-only">그룹 </span>
              <span className="min-w-0 truncate text-xs text-muted-foreground">
                {groupName}
              </span>
            </>
          ) : null}
          <MetaDot />
          <RelativeTime
            value={item.last_activity_at}
            className="shrink-0 text-xs text-muted-foreground"
          />
          {/* 목적지 RPC를 기다리는 동안 눌린 행에서 바로 보이게 한다. 배경색만으로는 눈에 띄지 않는다. */}
          {opening ? (
            <Spinner
              aria-label="여는 중"
              className="ml-auto size-3.5 shrink-0 text-muted-foreground"
            />
          ) : unread ? (
            <span className="ml-auto size-2 shrink-0 rounded-full bg-primary">
              <span className="sr-only">읽지 않음</span>
            </span>
          ) : null}
        </span>

        {/* 세 줄까지 흘려 긴 제목(최대 160자)이 목록을 밀어내지 않게 한다. 나머지는 상세에 있다. */}
        <span
          className={cn(
            "mt-0.5 line-clamp-3 text-sm break-keep",
            unread ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {item.reaction &&
          (item.kind === "post_reacted" || item.kind === "comment_reacted") ? (
            <ReactionEmoji
              reaction={item.reaction}
              className="mr-1 inline-block align-[-0.2em]"
            />
          ) : null}
          {getNotificationMessage(item)}
        </span>
        {item.kind === "anonymous_activity_restricted" ? (
          <span className="mt-1 line-clamp-2 text-xs break-words text-muted-foreground">
            {item.detail
              ? `사유: ${item.detail}`
              : "사유가 기록되지 않았습니다."}
            {item.restriction_expires_at
              ? ` · 만료: ${formatDateTime(item.restriction_expires_at)}`
              : ""}
          </span>
        ) : null}
      </span>
    </Link>
  );
}

function NotificationGroup({
  title,
  items,
  forceRead,
}: {
  title: string;
  items: NotificationItem[];
  forceRead: boolean;
}) {
  if (items.length === 0) return null;
  return (
    <section>
      <h2 className="px-4 pb-2 text-xs font-semibold tracking-wide text-muted-foreground md:px-1">
        {title}
      </h2>
      <ul className="divide-y border-y bg-card md:overflow-hidden md:rounded-xl md:border">
        {items.map((item) => (
          <li key={item.id}>
            <NotificationRow item={item} forceRead={forceRead} />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function NotificationInbox({
  initialPage,
  profileId,
}: {
  initialPage: NotificationPage;
  profileId: number;
}) {
  const pageFetcher = useFetcher<NotificationPage>();
  const markAllFetcher = useFetcher();
  const [storedState, setStoredState] = useState<{
    initialPage: NotificationPage;
    additionalPages: NotificationPage[];
    processedPage: NotificationPage | null;
  }>({ initialPage, additionalPages: [], processedPage: null });

  let state = storedState;
  if (state.initialPage !== initialPage) {
    state = {
      initialPage,
      additionalPages: [],
      processedPage: pageFetcher.data ?? null,
    };
    setStoredState(state);
  }

  const fetchedPage = pageFetcher.data;
  if (fetchedPage && state.processedPage !== fetchedPage) {
    state = {
      ...state,
      additionalPages: [...state.additionalPages, fetchedPage],
      processedPage: fetchedPage,
    };
    setStoredState(state);
  }

  const pages = [initialPage, ...state.additionalPages];
  const items = Array.from(
    new Map(
      pages.flatMap((page) => page.items).map((item) => [item.id, item]),
    ).values(),
  );
  const nextCursor = pages.at(-1)?.nextCursor ?? null;
  const groups = groupNotifications(items);

  // 제출 중과 그 뒤 revalidation까지가 idle이 아닌 구간이다. 그동안 행을 미리 읽음으로
  // 그려야 "모두 읽음"을 누른 순간 목록 전체가 함께 가라앉는다.
  const markAllPending = markAllFetcher.state !== "idle";
  const allLoadedRead = items.every(isRead);
  const loadingMore = pageFetcher.state !== "idle";

  return (
    <>
      <PageHeader
        hideOnScroll
        title="알림"
        actions={
          <markAllFetcher.Form method="post" action="/noti">
            <input type="hidden" name="intent" value="mark-all" />
            <Button
              type="submit"
              variant="ghost"
              size="icon"
              aria-label="모두 읽음"
              disabled={markAllPending || allLoadedRead}
            >
              <CheckCheckIcon />
            </Button>
          </markAllFetcher.Form>
        }
      />
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-5">
        <div className="flex items-center gap-2 px-4 pt-1 md:px-1 md:pt-0">
          <h1 className="hidden text-2xl font-semibold md:block">알림</h1>
          <div className="ml-auto flex items-center gap-1">
            <markAllFetcher.Form
              method="post"
              action="/noti"
              className="hidden md:block"
            >
              <input type="hidden" name="intent" value="mark-all" />
              <Button
                type="submit"
                variant="ghost"
                size="sm"
                disabled={markAllPending || allLoadedRead}
              >
                <CheckCheckIcon /> 모두 읽음
              </Button>
            </markAllFetcher.Form>
          </div>
        </div>

        <NotificationPermissionCard profileId={profileId} />

        {items.length === 0 ? (
          <Empty className="border-0 py-20">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <BellIcon />
              </EmptyMedia>
              <EmptyTitle>새 알림이 없습니다</EmptyTitle>
              <EmptyDescription>
                댓글·반응과 그룹 소식이 도착하면 여기에 모입니다.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <NotificationGroup
              title="최근 6시간"
              items={groups.recentSixHours}
              forceRead={markAllPending}
            />
            <NotificationGroup
              title="최근 24시간"
              items={groups.recentDay}
              forceRead={markAllPending}
            />
            <NotificationGroup
              title="이전 알림"
              items={groups.older}
              forceRead={markAllPending}
            />
          </>
        )}

        {nextCursor ? (
          <div className="px-4 md:px-1">
            <Button
              variant="outline"
              className="w-full"
              disabled={loadingMore}
              onClick={() => {
                const search = new URLSearchParams({
                  beforeId: nextCursor.beforeId,
                  beforeLastActivityAt: nextCursor.beforeLastActivityAt,
                });
                void pageFetcher.load(`/noti/page?${search}`);
              }}
            >
              {loadingMore ? (
                <>
                  <Spinner aria-hidden /> 불러오는 중
                </>
              ) : (
                "이전 알림 더 보기"
              )}
            </Button>
          </div>
        ) : null}
      </div>
    </>
  );
}

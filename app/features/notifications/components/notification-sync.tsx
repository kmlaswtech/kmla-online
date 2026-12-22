import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef } from "react";
import { useLocation, useRevalidator, useRouteLoaderData } from "react-router";

import {
  groupKeys,
  invalidateGroupContent,
  refreshGroupAccess,
} from "~/features/groups/data/cache";
import type { GroupDetail } from "~/features/groups/model/types";
import { notificationKeys } from "~/features/notifications/data/cache";
import { subscribeToNotifications } from "~/features/notifications/data/subscriptions";
import { resyncWebPushSubscription } from "~/features/notifications/data/push";
import { pokeKeys } from "~/features/pokes/data/cache";

const GROUP_ROUTE =
  /^\/groups\/(?!(?:create|discover|member-page|report-page)(?:\/|$))([^/]+)(?:\/|$)/;

/**
 * Realtime 신호를 모으는 간격. Realtime은 바뀐 행마다 따로 오므로 `모두 읽음` 한 번이 안 읽은 알림 수만큼 신호가 된다.
 * 신호마다 뱃지를 무효화하면 진행 중인 요청을 취소하고 다시 보내, 취소된 것까지 서버에서 그만큼 돈다.
 */
const NOTIFICATION_COALESCE_MS = 300;

/** 복귀 신호가 겹칠 때 뒤엣것을 버리는 간격. `focus`와 `visibilitychange`가 한 복귀에 둘 다 오기 때문이다. */
const RESUME_COALESCE_MS = 300;

/**
 * 화면 복귀 때 Push 구독을 다시 확인하는 최소 간격. 설치형 앱은 며칠씩 종료되지 않고 배경에서 되살아나므로
 * 뜰 때만 확인하면 그동안 죽은 구독을 고치지 못한다. 모바일은 앱을 자주 오가므로 복귀마다 묻지는 않는다.
 */
const PUSH_RESYNC_MIN_INTERVAL_MS = 5 * 60 * 1000;

/** 복귀 접근 확인 잠금을 붙들 수 있는 최대 시간. 응답 없는 연결이 이후 복귀 확인을 영영 막지 않게 한다. */
const GROUP_RESUME_TIMEOUT_MS = 10_000;

/** 게시물 목록을 그리지 않는 그룹 탭. 복귀 때 재검증해도 잃을 누적 페이지가 없다. */
const NON_POST_TABS = new Set(["members", "settings", "reports"]);

/**
 * 알림 Realtime과 창 focus 복귀를 받아 알림함과 셸 뱃지를 갱신한다 (`docs/DATA_CACHE_POLICY.md` §4).
 *
 * 신호는 뱃지 키만 무효화한다. 라우트 재검증은 대상을 고를 수 없어 그룹 상세·게시물까지 다시 받기 때문이다.
 * 알림함을 보고 있을 때, 그룹 복귀 확인에서 접근·권한 변경이 확인됐을 때, 게시물 목록이 없는 그룹 탭에서만 재검증한다.
 */
export function NotificationSync({ profileId }: { profileId: number }) {
  const queryClient = useQueryClient();
  const revalidator = useRevalidator();
  const location = useLocation();
  const groupData = useRouteLoaderData<{ group: GroupDetail }>(
    "routes/app/groups/detail",
  );
  const groupResume = useRef<{ slug: string; viewerId: number } | null>(null);
  const mounted = useRef(true);

  const finishGroupResume = useEffectEvent(
    (slug: string, viewerId: number, changed: boolean) => {
      if (
        !mounted.current ||
        viewerId !== profileId ||
        GROUP_ROUTE.exec(location.pathname)?.[1] !== slug
      )
        return;
      const tab = new URLSearchParams(location.search).get("tab");
      if (changed) {
        void revalidator.revalidate();
      } else if (tab && NON_POST_TABS.has(tab) && groupData?.group) {
        // 멤버·신고·설정 탭은 지킬 누적 목록이 없다. 남이 바꾼 목록을 복귀 때 다시 읽는다.
        void invalidateGroupContent(
          queryClient,
          groupData.group.group_id,
          slug,
        ).then(() => revalidator.revalidate());
      }
    },
  );

  const resumeGroup = useEffectEvent(async (slug: string) => {
    const viewerId = profileId;
    if (
      groupResume.current?.slug === slug &&
      groupResume.current.viewerId === viewerId
    )
      return;
    const resume = { slug, viewerId };
    groupResume.current = resume;
    const release = () => {
      if (groupResume.current === resume) groupResume.current = null;
    };
    // 진행 중인 요청을 취소해야 다음 복귀의 `fetchQuery`가 멈춘 요청을 이어받지 않고 새로 묻는다.
    const timeout = setTimeout(() => {
      release();
      void queryClient.cancelQueries({
        queryKey: groupKeys.detail(slug),
        exact: true,
      });
    }, GROUP_RESUME_TIMEOUT_MS);
    let changed = false;
    try {
      changed = await refreshGroupAccess(queryClient, slug, groupData?.group);
    } catch {
      // 일시적인 조회 실패로 누적 목록을 버리지 않는다. 화면을 유지하고 다음 복귀가 다시 확인한다.
      return;
    } finally {
      clearTimeout(timeout);
      release();
    }
    finishGroupResume(slug, viewerId, changed);
  });

  const sync = useEffectEvent((source: "notification" | "focus") => {
    void queryClient.invalidateQueries({ queryKey: notificationKeys.badge() });
    // 상대가 되찌르면 콕 찌르기 알림이 바뀐다. 떠 있는 프로필의 `콕 찔렀어요` 버튼이 이 신호로 다시 읽는다.
    void queryClient.invalidateQueries({ queryKey: pokeKeys.states() });

    // 콕 찌르기 화면의 받은 목록은 따로 구독하지 않는다. 찔리면 콕 찌르기 알림이 바뀌므로 그 신호로 다시 읽는다.
    if (location.pathname === "/noti" || location.pathname === "/pokes") {
      void revalidator.revalidate();
      return;
    }

    const slug = GROUP_ROUTE.exec(location.pathname)?.[1];
    if (source === "focus" && slug) void resumeGroup(slug);
  });

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeToNotifications(profileId, () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        sync("notification");
      }, NOTIFICATION_COALESCE_MS);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
  }, [profileId]);

  /**
   * 복귀 신호를 `focus`에만 걸지 않는다. 설치형 PWA는 되살릴 때 `focus`가 안 오기도 한다(특히 iOS).
   * 한 복귀에 둘 다 오면 짧은 간격 안의 두 번째와, 창이 안 보이는 동안의 신호는 버린다.
   */
  useEffect(() => {
    mounted.current = true;
    let lastResumeAt = 0;

    const onResume = () => {
      if (document.visibilityState !== "visible") return;

      const now = Date.now();
      if (now - lastResumeAt < RESUME_COALESCE_MS) return;
      lastResumeAt = now;
      sync("focus");
    };

    window.addEventListener("focus", onResume);
    document.addEventListener("visibilitychange", onResume);
    return () => {
      mounted.current = false;
      groupResume.current = null;
      window.removeEventListener("focus", onResume);
      document.removeEventListener("visibilitychange", onResume);
    };
  }, []);

  usePushSubscriptionResync(profileId);

  return null;
}

/**
 * 브라우저의 Push 구독이 서버에도 있는지 앱이 뜰 때와 화면으로 돌아올 때 확인한다. 서비스 워커는 새 endpoint를 올릴 세션이 없어 그 등록이 여기서 끝난다.
 * 끈 기기의 없는 구독은 새로 만들지 않는다. 앱에서 끈 알림이 저절로 켜지기 때문이다. 권한을 허용하고 켜기를 마치지 못한 기기는 이어서 켜고,
 * 켜 둔 기기에서 브라우저가 지운 구독은 다시 만든다.
 */
function usePushSubscriptionResync(profileId: number): void {
  useEffect(() => {
    let lastResyncAt = Date.now();
    void resyncWebPushSubscription();

    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastResyncAt < PUSH_RESYNC_MIN_INTERVAL_MS) return;
      lastResyncAt = now;
      void resyncWebPushSubscription();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [profileId]);
}

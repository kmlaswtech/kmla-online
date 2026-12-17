import { describe, expect, it, vi } from "vitest";

const { resolveNotificationDestination } = vi.hoisted(() => ({
  resolveNotificationDestination: vi.fn(),
}));

vi.mock("~/features/notifications/data/queries", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveNotificationDestination,
}));

import { NotificationInbox } from "~/features/notifications/components/notification-inbox";
import type { NotificationItem } from "~/features/notifications/model/types";
import { Toaster } from "~/shared/ui/toast";
import { renderRoute, screen, waitFor } from "../../../router";

function restrictedNotification(): NotificationItem {
  return {
    actor_avatar_url: null,
    actor_count: 1,
    actor_display_name: "",
    actor_identity: "system",
    category: "moderation",
    comment_excerpt: null,
    comment_id: "",
    created_at: "2026-08-31T00:00:00Z",
    detail: "반복적인 익명 괴롭힘",
    group_id: "group-id",
    group_name: "테스트 그룹",
    id: "notification-id",
    importance: "high",
    kind: "anonymous_activity_restricted",
    last_activity_at: "2026-08-31T00:00:00Z",
    post_id: "",
    reaction: null,
    read_at: "",
    reservation_id: 0,
    restriction_expires_at: "2026-09-07T09:30:00Z",
    target_profile_id: 0,
    title: "그룹 익명 활동이 제한되었습니다.",
  };
}

describe("NotificationInbox", () => {
  it("keeps mark-all-read actions without notification settings entry points", () => {
    renderRoute(
      () => (
        <NotificationInbox
          initialPage={{ items: [], nextCursor: null }}
          profileId={1}
        />
      ),
      { path: "/noti" },
    );

    expect(screen.queryAllByLabelText("알림 설정")).toHaveLength(0);
    expect(screen.getAllByRole("button", { name: "모두 읽음" })).toHaveLength(
      2,
    );
  });
  it("shows restriction detail and expiry only for the restriction kind", () => {
    renderRoute(() => (
      <NotificationInbox
        initialPage={{ items: [restrictedNotification()], nextCursor: null }}
        profileId={1}
      />
    ));

    expect(
      screen.getByText("사유: 반복적인 익명 괴롭힘", { exact: false }),
    ).toHaveTextContent(/만료:/);
  });

  it("shows the comment body and the reaction kind in place of the stored title", () => {
    renderRoute(() => (
      <NotificationInbox
        initialPage={{
          items: [
            {
              ...restrictedNotification(),
              id: "comment",
              kind: "post_commented",
              title: "내 게시물에 새 댓글이 등록되었습니다.",
              comment_excerpt: "저도 참석할게요!",
            },
            {
              ...restrictedNotification(),
              id: "reaction",
              kind: "post_reacted",
              title: "새 반응이 등록되었습니다.",
              reaction: "haha",
            },
          ],
          nextCursor: null,
        }}
        profileId={1}
      />
    ));

    expect(screen.getByText("저도 참석할게요!")).toBeInTheDocument();
    expect(
      screen.getByText("게시물에 ‘웃겨요’ 반응을 남겼습니다."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/등록되었습니다/)).not.toBeInTheDocument();
    expect(
      screen
        .getAllByRole("presentation", { hidden: true })
        .some((image) => image.getAttribute("src")?.endsWith("1f606.svg")),
    ).toBe(true);
  });

  it("loads older notifications through the non-revalidating page route", async () => {
    const pageLoader = vi.fn((_args: { request: Request }) =>
      Promise.resolve({
        items: [],
        nextCursor: null,
      }),
    );
    const { user } = renderRoute(
      () => (
        <NotificationInbox
          initialPage={{
            items: [restrictedNotification()],
            nextCursor: {
              beforeId: "notification-id",
              beforeLastActivityAt: "2026-08-31T00:00:00Z",
            },
          }}
          profileId={1}
        />
      ),
      {
        path: "/noti",
        routes: [{ path: "/noti/page", loader: pageLoader }],
      },
    );

    await user.click(screen.getByRole("button", { name: "이전 알림 더 보기" }));

    await waitFor(() => expect(pageLoader).toHaveBeenCalledOnce());
    expect(pageLoader.mock.calls[0][0].request.url).toBe(
      "http://localhost/noti/page?beforeId=notification-id&beforeLastActivityAt=2026-08-31T00%3A00%3A00Z",
    );
  });

  /**
   * 회귀: 알림함 행은 앱 셸 밖의 `/noti/open`을 거쳐 갔다. 그 route는 아무것도 그리지 않아 셸이
   * 내려가고, 목적지의 loader가 게이트부터 전부 다시 도는 동안 흰 화면이 1~3초 남았다.
   */
  it("opens the destination from the inbox without leaving the app shell", async () => {
    resolveNotificationDestination.mockResolvedValue(
      "/groups/test/posts/post-id",
    );
    const openRoute = vi.fn(() => null);
    const { user } = renderRoute(
      () => (
        <NotificationInbox
          initialPage={{ items: [restrictedNotification()], nextCursor: null }}
          profileId={1}
        />
      ),
      {
        path: "/noti",
        routes: [
          { path: "/noti/open/:notificationId", Component: openRoute },
          {
            path: "/groups/:slug/posts/:postId",
            Component: () => <p>게시물 화면</p>,
          },
        ],
      },
    );

    await user.click(screen.getByRole("link", { name: /익명 활동이 제한/ }));

    expect(await screen.findByText("게시물 화면")).toBeInTheDocument();
    expect(resolveNotificationDestination).toHaveBeenCalledWith(
      "notification-id",
    );
    expect(openRoute).not.toHaveBeenCalled();
  });

  it("marks cached group post lists stale when opening a notification", async () => {
    resolveNotificationDestination.mockResolvedValue(
      "/groups/test/posts/post-id",
    );
    const { user, queryClient } = renderRoute(
      () => (
        <NotificationInbox
          initialPage={{ items: [restrictedNotification()], nextCursor: null }}
          profileId={1}
        />
      ),
      {
        path: "/noti",
        routes: [
          {
            path: "/groups/:slug/posts/:postId",
            Component: () => <p>게시물 화면</p>,
          },
        ],
      },
    );
    const key = [
      "groups",
      "posts",
      "group-id",
      { categoryId: null, cursor: null },
    ];
    queryClient.setQueryData(key, { posts: [], nextCursor: null });

    await user.click(screen.getByRole("link", { name: /익명 활동이 제한/ }));

    expect(await screen.findByText("게시물 화면")).toBeInTheDocument();
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
  });

  /** 회귀: 목적지가 알림함 자신이면 화면이 그대로라 눌림 표시가 남고 그 행을 다시 누를 수 없었다. */
  it("lets a row be pressed again when its destination is the inbox itself", async () => {
    resolveNotificationDestination.mockResolvedValue("/noti");
    const { user } = renderRoute(
      () => (
        <NotificationInbox
          initialPage={{ items: [restrictedNotification()], nextCursor: null }}
          profileId={1}
        />
      ),
      { path: "/noti" },
    );
    const row = () => screen.getByRole("link", { name: /익명 활동이 제한/ });

    const before = resolveNotificationDestination.mock.calls.length;
    await user.click(row());
    await waitFor(() => expect(row()).not.toHaveAttribute("aria-busy"));
    await user.click(row());

    await waitFor(() =>
      expect(resolveNotificationDestination).toHaveBeenCalledTimes(before + 2),
    );
  });

  /** 회귀: 나간 그룹의 글처럼 열 수 없는 알림을 누르면 아무 일도 일어나지 않은 것처럼 보였다. */
  it.each([
    {
      name: "a group post",
      item: { kind: "group_posted", post_id: "post-id" },
      title: "게시물을 열 수 없습니다",
      reason: "삭제되었거나 ‘테스트 그룹’ 멤버만 볼 수 있습니다.",
    },
    {
      name: "a profile post",
      item: {
        kind: "post_mentioned",
        post_id: "post-id",
        group_id: "",
        group_name: "",
      },
      title: "게시물을 열 수 없습니다",
      reason: "삭제되었거나 비공개로 바뀌었습니다.",
    },
    {
      name: "a comment",
      item: {
        kind: "comment_replied",
        post_id: "post-id",
        comment_id: "comment-id",
      },
      title: "댓글을 열 수 없습니다",
      reason: "삭제되었거나 ‘테스트 그룹’ 멤버만 볼 수 있습니다.",
    },
    {
      name: "a group",
      item: { kind: "group_role_changed" },
      title: "그룹을 열 수 없습니다",
      reason: "삭제되었거나 가입하지 않은 그룹입니다.",
    },
  ] satisfies {
    name: string;
    item: Partial<NotificationItem>;
    title: string;
    reason: string;
  }[])("says why $name cannot be opened", async ({ item, title, reason }) => {
    resolveNotificationDestination.mockResolvedValue("/noti");
    const { user } = renderRoute(
      () => (
        <>
          <NotificationInbox
            initialPage={{
              items: [{ ...restrictedNotification(), ...item }],
              nextCursor: null,
            }}
            profileId={1}
          />
          <Toaster />
        </>
      ),
      { path: "/noti" },
    );

    await user.click(screen.getByRole("link", { name: /익명 활동이 제한/ }));

    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.getByText(reason)).toBeInTheDocument();
  });

  it("stays quiet for a notification that never had anything to open", async () => {
    resolveNotificationDestination.mockResolvedValue("/noti");
    const { user } = renderRoute(
      () => (
        <>
          <NotificationInbox
            initialPage={{
              items: [
                {
                  ...restrictedNotification(),
                  kind: "official_group_left",
                  group_id: "",
                  group_name: "",
                },
              ],
              nextCursor: null,
            }}
            profileId={1}
          />
          <Toaster />
        </>
      ),
      { path: "/noti" },
    );
    const row = screen.getByRole("link", { name: /익명 활동이 제한/ });

    await user.click(row);
    await waitFor(() => expect(row).not.toHaveAttribute("aria-busy"));

    expect(screen.queryByText(/열 수 없습니다/)).not.toBeInTheDocument();
  });

  it("falls back to the landing route when the destination cannot be resolved", async () => {
    resolveNotificationDestination.mockRejectedValue(new Error("offline"));
    const { user } = renderRoute(
      () => (
        <NotificationInbox
          initialPage={{ items: [restrictedNotification()], nextCursor: null }}
          profileId={1}
        />
      ),
      {
        path: "/noti",
        routes: [
          {
            path: "/noti/open/:notificationId",
            Component: () => <p>알림 열기</p>,
          },
        ],
      },
    );

    await user.click(screen.getByRole("link", { name: /익명 활동이 제한/ }));

    expect(await screen.findByText("알림 열기")).toBeInTheDocument();
  });
});

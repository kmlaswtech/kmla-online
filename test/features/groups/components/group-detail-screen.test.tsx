import { Link, useLocation } from "react-router";
import { describe, expect, it } from "vitest";

import { GroupDetailScreen } from "~/features/groups/components/group-detail-screen";
import type { GroupDetail } from "~/features/groups/model/types";
import { renderRoute, screen } from "../../../router";

const baseGroup: GroupDetail = {
  id: "7ba5eb3b-cb00-4d8d-8cc7-607fb089be25",
  group_id: "7ba5eb3b-cb00-4d8d-8cc7-607fb089be25",
  slug: "test-group",
  name: "테스트 그룹",
  description: "그룹 설명",
  kind: "unofficial",
  access: "full",
  visibility: "public",
  join_method: "open",
  audience_profile_types: ["student", "alumni"],
  eligibility: null,
  eligible_profile_types: null,
  eligible_cohorts: null,
  default_notification_level: "all",
  identity_policy: "identified",
  posting_policy: "members",
  hide_staff_roles: false,
  icon_path: null,
  cover_path: null,
  member_count: 12,
  membership_state: "member",
  member_role: "member",
  requested_at: null,
  pinned_at: null,
};

const officialFields: Partial<GroupDetail> = {
  kind: "official",
  visibility: null,
  join_method: null,
  audience_profile_types: null,
  eligibility: "profile_types",
  eligible_profile_types: ["student"],
};

function DetailHarness({
  group = baseGroup,
  canDeleteOfficial = false,
}: {
  group?: GroupDetail;
  canDeleteOfficial?: boolean;
}) {
  const location = useLocation();

  return (
    <>
      <span data-testid="location-search">{location.search}</span>
      <GroupDetailScreen
        group={group}
        profileId={1}
        viewerName="홍길동"
        viewerAvatarUrl={null}
        canDeleteOfficial={canDeleteOfficial}
      />
    </>
  );
}

describe("GroupDetailScreen", () => {
  it("does not show a separator before the only official group option", async () => {
    const { user } = renderRoute(
      () => <DetailHarness group={{ ...baseGroup, ...officialFields }} />,
      {
        path: "/groups/:slug",
        initialEntries: ["/groups/test-group"],
      },
    );

    await user.click(screen.getByRole("button", { name: "그룹 옵션" }));

    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
  });

  it("returns to posts when the mobile group name is selected", async () => {
    const { user } = renderRoute(DetailHarness, {
      path: "/groups/:slug",
      initialEntries: ["/groups/test-group?tab=members"],
    });

    await user.click(screen.getByRole("button", { name: "테스트 그룹" }));

    expect(screen.getByTestId("location-search")).toHaveTextContent("");
    expect(screen.getByText("아직 게시물이 없습니다")).toBeInTheDocument();
  });

  it("shows the post tab by default without repeating the member role", () => {
    renderRoute(DetailHarness, {
      path: "/groups/:slug",
      initialEntries: ["/groups/test-group"],
    });

    expect(screen.getByRole("button", { name: "게시물" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByText("아직 게시물이 없습니다")).toBeInTheDocument();
    expect(screen.getByText(/공개 그룹/)).toHaveTextContent(
      "공개 그룹 · 멤버 12명",
    );
    expect(screen.getByText(/공개 그룹/)).not.toHaveTextContent(
      "멤버 12명 · 멤버",
    );
    expect(
      screen.queryByRole("button", { name: "열기" }),
    ).not.toBeInTheDocument();
  });

  it("offers the detail join button to anyone the group is shown to", () => {
    renderRoute(
      () => (
        <DetailHarness
          group={{ ...baseGroup, membership_state: "none", member_role: null }}
        />
      ),
      { path: "/groups/:slug", initialEntries: ["/groups/test-group"] },
    );

    expect(
      screen.getByRole("button", { name: "그룹 가입" }),
    ).toBeInTheDocument();
  });

  // 비공개 그룹 링크로는 가입 요청만 할 수 있고 승인은 운영진이 한다. 주소창으로도 나눌 수 있으니
  // 메뉴를 운영진에게만 두지 않는다(§7.20).
  it("offers the group link to every member", async () => {
    const cases: [Partial<GroupDetail>, boolean][] = [
      [{ member_role: "member" }, true],
      [{ join_method: "approval", member_role: "member" }, true],
      [
        {
          visibility: "private",
          join_method: "approval",
          audience_profile_types: null,
          member_role: "member",
        },
        true,
      ],
      [
        {
          visibility: "private",
          join_method: "approval",
          audience_profile_types: null,
          member_role: "admin",
        },
        true,
      ],
      [{ ...officialFields, member_role: "member" }, true],
    ];

    for (const [overrides, visible] of cases) {
      const { user, unmount } = renderRoute(
        () => <DetailHarness group={{ ...baseGroup, ...overrides }} />,
        {
          path: "/groups/:slug",
          initialEntries: ["/groups/test-group"],
        },
      );

      await user.click(screen.getByRole("button", { name: "그룹 옵션" }));
      await screen.findByRole("menuitem", { name: "알림 설정" });
      expect(
        screen.queryByRole("menuitem", { name: "그룹 링크 복사" }) !== null,
      ).toBe(visible);
      unmount();
    }
  });

  it("asks for approval on a public approval group", () => {
    renderRoute(
      () => (
        <DetailHarness
          group={{
            ...baseGroup,
            join_method: "approval",
            membership_state: "none",
            member_role: null,
          }}
        />
      ),
      { path: "/groups/:slug", initialEntries: ["/groups/test-group"] },
    );

    expect(
      screen.getByRole("button", { name: "가입 요청" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/공개 그룹|공개 · 승인 가입/)[0]).toBeVisible();
  });

  it("lets anyone with the link request a private group", () => {
    renderRoute(
      () => (
        <DetailHarness
          group={{
            ...baseGroup,
            access: "preview",
            visibility: "private",
            join_method: "approval",
            audience_profile_types: null,
            membership_state: "none",
            member_role: null,
          }}
        />
      ),
      { path: "/groups/:slug", initialEntries: ["/groups/test-group"] },
    );

    expect(
      screen.getByRole("button", { name: "가입 요청" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/비공개 그룹/)).toBeInTheDocument();
  });

  it("tells a profile outside the audience only who the group is for", () => {
    renderRoute(
      () => (
        <DetailHarness
          group={{
            ...baseGroup,
            access: "audience_only",
            name: "",
            description: "",
            membership_state: "none",
            member_role: null,
          }}
        />
      ),
      { path: "/groups/:slug", initialEntries: ["/groups/test-group"] },
    );

    expect(
      screen.getByText("재학생·졸업생에게 공개된 그룹입니다."),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "그룹 가입" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "가입 요청" }),
    ).not.toBeInTheDocument();
  });

  it("opens official-group settings for an app administrator without membership", () => {
    renderRoute(
      () => (
        <DetailHarness
          group={{
            ...baseGroup,
            ...officialFields,
            membership_state: "none",
            member_role: null,
          }}
          canDeleteOfficial
        />
      ),
      {
        path: "/groups/:slug",
        initialEntries: ["/groups/test-group?tab=settings"],
      },
    );

    expect(screen.getByRole("button", { name: "그룹 삭제" })).toBeVisible();
    expect(screen.getByText("앱 관리자")).toBeVisible();
    expect(screen.queryByText("게시물 카테고리")).not.toBeInTheDocument();
  });

  /**
   * 회귀: 반응 목록을 닫는 이동이 늦게 반영되면 탭 skeleton이 목록을 대신해, 더 불러온 글이 언마운트되고
   * 스크롤이 맨 위로 튀었다. 화면 위에 뜨는 것을 여닫는 이동은 탭을 바꾸지 않는다.
   */
  it.each(["?reactions=post%3A1", "?image=1", "?search=1"])(
    "keeps the post list mounted while %s is pending",
    async (search) => {
      const { user } = renderRoute(
        () => (
          <>
            <Link to={search}>이동</Link>
            <DetailHarness />
          </>
        ),
        {
          path: "/groups/:slug",
          initialEntries: ["/groups/test-group"],
          loader: ({ request }) =>
            new URL(request.url).search ? new Promise(() => undefined) : null,
        },
      );
      const list = await screen.findByText("아직 게시물이 없습니다");

      await user.click(screen.getByRole("link", { name: "이동" }));
      await new Promise((resolve) => setTimeout(resolve, 400));

      expect(list).toBeInTheDocument();
    },
  );

  it("shows the next tab's skeleton while a tab change is pending", async () => {
    const { user } = renderRoute(DetailHarness, {
      path: "/groups/:slug",
      initialEntries: ["/groups/test-group"],
      loader: ({ request }) =>
        new URL(request.url).search ? new Promise(() => undefined) : null,
    });

    await user.click(await screen.findByRole("button", { name: "멤버" }));

    expect(await screen.findByText(/멤버 탭을/)).toBeInTheDocument();
  });

  it("stores the selected member tab in the URL", async () => {
    const { user } = renderRoute(DetailHarness, {
      path: "/groups/:slug",
      initialEntries: ["/groups/test-group"],
    });

    await user.click(screen.getByRole("button", { name: "멤버" }));

    expect(screen.getByTestId("location-search")).toHaveTextContent(
      "?tab=members",
    );
    expect(
      screen.getByText("멤버 목록을 불러오는 중입니다."),
    ).toBeInTheDocument();
  });

  it("shows settings and the member directory to managers", () => {
    const { unmount } = renderRoute(DetailHarness, {
      path: "/groups/:slug",
      initialEntries: ["/groups/test-group?tab=members"],
    });

    expect(
      screen.queryByRole("button", { name: "그룹 설정" }),
    ).not.toBeInTheDocument();
    unmount();

    const manager = {
      ...baseGroup,
      member_role: "manager" as const,
    };

    renderRoute(() => <DetailHarness group={manager} />, {
      path: "/groups/:slug",
      initialEntries: ["/groups/test-group?tab=members"],
    });

    expect(screen.getByRole("button", { name: "멤버" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "그룹 설정" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("멤버 목록을 불러오는 중입니다."),
    ).toBeInTheDocument();
  });
});

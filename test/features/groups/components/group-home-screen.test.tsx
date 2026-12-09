import { describe, expect, it, vi } from "vitest";
import { within } from "@testing-library/react";

import { GroupHomeScreen } from "~/features/groups/components/group-home-screen";
import type { GroupHomeItem } from "~/features/groups/model/types";
import { renderRoute, screen } from "../../../router";

function homeGroup(
  values: Partial<GroupHomeItem> & Pick<GroupHomeItem, "group_id" | "name">,
): GroupHomeItem {
  return {
    id: values.group_id,
    slug: values.group_id,
    description: "",
    kind: "unofficial",
    visibility: "public",
    join_method: "open",
    audience_profile_types: ["student", "alumni"],
    eligibility: null,
    eligible_profile_types: null,
    eligible_cohorts: null,
    default_notification_level: "all",
    identity_policy: "identified",
    posting_policy: "members",
    icon_path: null,
    cover_path: null,
    member_count: 12,
    last_posted_at: null,
    membership_state: "member",
    member_role: "member",
    pinned_at: null,
    ...values,
  };
}

function officialGroup(
  values: Partial<GroupHomeItem> & Pick<GroupHomeItem, "group_id" | "name">,
): GroupHomeItem {
  return homeGroup({
    kind: "official",
    visibility: null,
    join_method: null,
    audience_profile_types: null,
    eligibility: "profile_types",
    eligible_profile_types: ["student"],
    ...values,
  });
}

function renderHome(groups: GroupHomeItem[], isTeacher = false) {
  return renderRoute(
    () => (
      <GroupHomeScreen
        groups={groups}
        newPostCounts={{}}
        isTeacher={isTeacher}
        profileId={1}
      />
    ),
    { path: "/groups" },
  );
}

function listedGroupNames() {
  return screen
    .getAllByRole("article")
    .map(
      (row) =>
        within(row).getAllByRole("link", { hidden: true })[0]?.textContent,
    );
}

describe("GroupHomeScreen", () => {
  it("lists official and unofficial groups together without tabs", () => {
    renderHome([
      officialGroup({ group_id: "notice", name: "학교 공지" }),
      homeGroup({ group_id: "makers", name: "메이커스 랩" }),
    ]);

    expect(
      screen.queryByRole("button", { name: "공식" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "비공식" }),
    ).not.toBeInTheDocument();
    expect(listedGroupNames()).toEqual(["학교 공지", "메이커스 랩"]);
  });

  it("marks only official groups with the official badge", () => {
    renderHome([
      officialGroup({ group_id: "notice", name: "학교 공지" }),
      homeGroup({ group_id: "makers", name: "메이커스 랩" }),
    ]);

    const rows = screen.getAllByRole("article");
    expect(rows).toHaveLength(2);
    const [official, unofficial] = rows as [HTMLElement, HTMLElement];
    expect(
      within(official).getByRole("img", { name: "공식 그룹" }),
    ).toBeInTheDocument();
    expect(
      within(unofficial).queryByRole("img", { name: "공식 그룹" }),
    ).not.toBeInTheDocument();
  });

  it("orders pinned groups first, then official, then unofficial by recent posts", () => {
    renderHome([
      homeGroup({
        group_id: "quiet",
        name: "조용한 모임",
        last_posted_at: null,
      }),
      homeGroup({
        group_id: "busy",
        name: "활발한 모임",
        last_posted_at: "2026-12-02T10:00:00Z",
      }),
      officialGroup({
        group_id: "old-notice",
        name: "옛 공지",
        last_posted_at: "2026-11-01T00:00:00Z",
      }),
      officialGroup({
        group_id: "new-notice",
        name: "새 공지",
        last_posted_at: "2026-12-01T00:00:00Z",
      }),
      homeGroup({
        group_id: "pinned-earlier",
        name: "먼저 고정",
        pinned_at: "2026-11-20T00:00:00Z",
      }),
      officialGroup({
        group_id: "pinned-later",
        name: "나중 고정 공지",
        pinned_at: "2026-11-25T00:00:00Z",
        last_posted_at: null,
      }),
    ]);

    expect(listedGroupNames()).toEqual([
      "나중 고정 공지",
      "먼저 고정",
      "새 공지",
      "옛 공지",
      "활발한 모임",
      "조용한 모임",
    ]);
  });

  it("offers group discovery to teachers too", () => {
    renderHome([], true);

    expect(screen.getByRole("link", { name: /그룹 찾아보기/ })).toHaveAttribute(
      "href",
      "/groups/discover",
    );
    expect(
      screen.getByText("아직 가입한 그룹이 없습니다."),
    ).toBeInTheDocument();
  });

  it("opens the pin dialog with a long press on touch", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      matches: query === "(max-width: 767px)",
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    const group = officialGroup({ group_id: "notice", name: "학교 공지" });
    const { user } = renderHome([group]);

    await user.pointer({
      keys: "[TouchA>]",
      target: screen.getByRole("link", { name: group.name }),
    });
    const dialog = await screen.findByRole("dialog");
    await user.pointer({ keys: "[/TouchA]" });

    expect(dialog).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "취소" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

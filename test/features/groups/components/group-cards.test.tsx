import { describe, expect, it } from "vitest";

import { GroupDiscoverCard } from "~/features/groups/components/group-discover-card";
import { GroupMobileDiscoverCard } from "~/features/groups/components/group-mobile-discover-card";
import { GroupSummaryRow } from "~/features/groups/components/group-summary-row";
import type {
  DiscoverGroupItem,
  GroupHomeItem,
} from "~/features/groups/model/types";
import { renderRoute, screen } from "../../../router";

const homeFields = {
  visibility: "public",
  audience_profile_types: ["student", "alumni"],
  eligibility: null,
  eligible_profile_types: null,
  eligible_cohorts: null,
  default_notification_level: "all",
  last_posted_at: null,
} satisfies Partial<GroupHomeItem>;

const group: DiscoverGroupItem = {
  group_id: "group-1",
  slug: "test-group",
  name: "테스트 그룹",
  description: "설명",
  join_method: "approval",
  identity_policy: "identified",
  icon_path: null,
  cover_path: null,
  member_count: 12,
  membership_state: "none",
  member_role: null,
  requested_at: null,
  sort_rank: 1,
};

describe("group cards", () => {
  it("describes unpinning directly in the long-press confirmation", async () => {
    const { user } = renderRoute(() => (
      <GroupSummaryRow
        group={{
          ...group,
          id: group.group_id,
          kind: "unofficial",
          posting_policy: "members",
          ...homeFields,
          membership_state: "member",
          pinned_at: "2026-10-16T00:00:00Z",
        }}
        newPostCount={0}
        profileId={1}
      />
    ));

    await user.pointer({
      keys: "[TouchA>]",
      target: screen.getByRole("link", { name: group.name }),
    });

    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "이 그룹의 고정을 해제할까요?",
    );
    await user.pointer({ keys: "[/TouchA]" });
  });

  it("shows the joining method on a mobile discover card", () => {
    renderRoute(() => <GroupMobileDiscoverCard group={group} profileId={1} />);

    expect(screen.getByText("승인 가입 · 멤버 12명")).toBeVisible();
  });

  it("asks for approval on a public approval group in discovery", () => {
    renderRoute(() => <GroupDiscoverCard group={group} profileId={1} />);

    expect(screen.getByText("승인 가입")).toBeVisible();
    expect(screen.getByRole("button", { name: "가입 요청" })).toBeVisible();
  });

  it("joins a free-joining group directly from discovery", () => {
    renderRoute(() => (
      <GroupDiscoverCard
        group={{ ...group, join_method: "open" }}
        profileId={1}
      />
    ));

    expect(screen.getByText("자유 가입")).toBeVisible();
    expect(screen.getByRole("button", { name: "가입" })).toBeVisible();
  });

  it("shows an open action for members on a discover card", () => {
    renderRoute(() => (
      <GroupDiscoverCard
        group={{ ...group, membership_state: "member" }}
        profileId={1}
      />
    ));

    expect(screen.getByRole("button", { name: "열기" })).toHaveAttribute(
      "href",
      "/groups/test-group",
    );
  });

  it("keeps the narrow pin action keyboard reachable", async () => {
    const { user } = renderRoute(() => (
      <GroupSummaryRow
        group={
          {
            ...group,
            id: group.group_id,
            kind: "unofficial",
            posting_policy: "members",
            ...homeFields,
            membership_state: "member",
            pinned_at: null,
          } satisfies GroupHomeItem
        }
        newPostCount={0}
        profileId={1}
      />
    ));

    await user.tab();
    await user.tab();
    expect(screen.getByRole("button", { name: "그룹 고정" })).toHaveFocus();
  });

  it("shows the blue new-post badge only when the group has new posts", () => {
    const homeGroup = {
      ...group,
      id: group.group_id,
      kind: "unofficial" as const,
      posting_policy: "members" as const,
      ...homeFields,
      membership_state: "member" as const,
      pinned_at: null,
    } satisfies GroupHomeItem;
    const { unmount } = renderRoute(() => (
      <GroupSummaryRow group={homeGroup} newPostCount={3} profileId={1} />
    ));

    expect(screen.getByText("새 게시물 3개")).toBeVisible();
    unmount();
    renderRoute(() => (
      <GroupSummaryRow group={homeGroup} newPostCount={0} profileId={1} />
    ));
    expect(screen.queryByText("새 게시물 3개")).not.toBeInTheDocument();
  });
});

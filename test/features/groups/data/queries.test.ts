import { beforeEach, describe, expect, it, vi } from "vitest";

const { createProfileMediaUrls, getSupabase } = vi.hoisted(() => ({
  createProfileMediaUrls: vi.fn(),
  getSupabase: vi.fn(),
}));

vi.mock("~/features/profiles/data/media", () => ({ createProfileMediaUrls }));
vi.mock("~/shared/supabase/client", () => ({ getSupabase }));

import {
  listGroupJoinRequests,
  listGroupMembers,
  loadGroupDetail,
  loadGroupHome,
} from "~/features/groups/data/queries";

/**
 * 명부와 가입 신청 목록은 `profiles.avatar_path`를 그대로 받는다. 서명하지 않으면 화면이
 * object path를 `<img src>`에 넣어 상대 경로 요청을 내보내고, 아바타가 전부 기본 실루엣이
 * 된다.
 */
describe("group roster avatars", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createProfileMediaUrls.mockResolvedValue(
      new Map([["profiles/avatar.webp", "https://signed.example/avatar"]]),
    );
  });

  it("signs member avatars without touching the raw path", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [
        {
          membership_id: "membership-1",
          role: "member",
          joined_at: "2026-01-01T00:00:00Z",
          cohort: 30,
          is_returning_student: false,
          pub_id: "hanbyeol-25",
          name: "이한별",
          avatar_path: "profiles/avatar.webp",
        },
      ],
      error: null,
    });
    getSupabase.mockReturnValue({ rpc });

    const page = await listGroupMembers("group-id");

    expect(page.members[0]).toMatchObject({
      avatar_path: "profiles/avatar.webp",
      avatar_url: "https://signed.example/avatar",
    });
  });

  it("leaves an unsigned join request avatar null", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [
        {
          request_id: "request-1",
          requested_at: "2026-01-02T00:00:00Z",
          cohort: 31,
          is_returning_student: false,
          pub_id: "joiner",
          name: "김가입",
          avatar_path: "profiles/missing.webp",
        },
      ],
      error: null,
    });
    getSupabase.mockReturnValue({ rpc });

    const [request] = await listGroupJoinRequests("group-id");

    expect(request?.avatar_url).toBeNull();
  });
});

/**
 * RLS에 가려진 비공식 그룹은 주소로 미리보기 RPC를 다시 묻는다. 비공개 그룹은 초대 미리보기 수준을,
 * 공개 대상 밖의 공개 그룹은 공개 대상만 받는다(§7.4, §7.5).
 */
describe("group detail link preview", () => {
  beforeEach(() => vi.clearAllMocks());

  const emptyQuery = {
    select: () => emptyQuery,
    eq: () => emptyQuery,
    maybeSingle: () => Promise.resolve({ data: null, error: null }),
  };

  function mockPreview(data: Record<string, unknown> | null) {
    const maybeSingle = vi.fn().mockResolvedValue({ data, error: null });
    const rpc = vi.fn().mockReturnValue({ maybeSingle });
    getSupabase.mockReturnValue({ from: () => emptyQuery, rpc });
    return rpc;
  }

  it("falls back to the private group preview when the group row is hidden", async () => {
    const rpc = mockPreview({
      group_id: "group-id",
      slug: "8f2a1c4e6b9d7a",
      name: "필름 서클",
      description: "설명",
      visibility: "private",
      join_method: "approval",
      identity_policy: "optional_anonymous",
      posting_policy: "members",
      member_count: 3,
      requested_at: "2026-01-02T00:00:00Z",
      audience_profile_types: null,
      audience_allowed: true,
    });

    const group = await loadGroupDetail("8f2a1c4e6b9d7a");

    expect(rpc).toHaveBeenCalledWith("get_group_link_preview", {
      p_slug: "8f2a1c4e6b9d7a",
    });
    expect(group).toMatchObject({
      access: "preview",
      group_id: "group-id",
      name: "필름 서클",
      kind: "unofficial",
      visibility: "private",
      join_method: "approval",
      icon_path: null,
      cover_path: null,
      membership_state: "requested",
      member_role: null,
    });
  });

  it("keeps only the audience of a public group outside it", async () => {
    mockPreview({
      group_id: "group-id",
      slug: "makers-lab",
      name: null,
      description: null,
      visibility: "public",
      join_method: null,
      identity_policy: null,
      posting_policy: null,
      member_count: null,
      requested_at: null,
      audience_profile_types: ["student", "alumni"],
      audience_allowed: false,
    });

    await expect(loadGroupDetail("makers-lab")).resolves.toMatchObject({
      access: "audience_only",
      name: "",
      audience_profile_types: ["student", "alumni"],
      member_count: 0,
      membership_state: "none",
    });
  });

  it("asks for a custom address preview only after the row turns out hidden", async () => {
    const rpc = mockPreview(null);

    await expect(loadGroupDetail("film-circle")).resolves.toBeNull();
    expect(rpc).toHaveBeenCalledOnce();
  });
});

/** 최근 게시물 활동 순서(§7.3)는 저장 열이 아니라 RPC로 읽어 그룹 홈 항목에 붙인다. */
describe("group home last posts", () => {
  beforeEach(() => vi.clearAllMocks());

  it("attaches each group's newest post time from the RPC", async () => {
    const membershipQuery = {
      select: () =>
        Promise.resolve({
          data: [
            {
              role: "member",
              pinned_at: null,
              groups: { id: "busy", name: "활발한 모임", icon_path: null },
            },
            {
              role: "owner",
              pinned_at: null,
              groups: { id: "quiet", name: "조용한 모임", icon_path: null },
            },
          ],
          error: null,
        }),
    };
    const rpc = vi.fn().mockResolvedValue({
      data: [
        { group_id: "busy", last_posted_at: "2026-12-02T10:00:00Z" },
        { group_id: "quiet", last_posted_at: null },
      ],
      error: null,
    });
    getSupabase.mockReturnValue({ from: () => membershipQuery, rpc });

    const groups = await loadGroupHome();

    expect(rpc).toHaveBeenCalledWith("get_my_group_last_posted_at");
    expect(
      groups.map(({ group_id, last_posted_at }) => [group_id, last_posted_at]),
    ).toEqual([
      ["busy", "2026-12-02T10:00:00Z"],
      ["quiet", null],
    ]);
  });
});

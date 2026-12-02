import { getSupabase } from "~/shared/supabase/client";
import type {
  DiscoverGroupItem,
  GroupDiscoveryCursor,
  GroupDiscoveryPage,
  GroupDetail,
  GroupHomeItem,
  GroupInvite,
  GroupInvitePreview,
  GroupJoinRequest,
  GroupMember,
  GroupMemberCursor,
  GroupMemberPage,
  GroupMemberRole,
  GroupNewPostCounts,
  GroupSummary,
  OfficialGroupEligibilityChange,
  OfficialGroupEligibilityValues,
} from "~/features/groups/model/types";
import { createGroupMediaUrls } from "~/features/groups/data/files";
import { eligibilityArgs } from "~/features/groups/data/rpc-args";
import { sqlNull } from "~/shared/supabase/rpc";
import { createProfileMediaUrls } from "~/features/profiles/data/media";

const GROUP_COLUMNS =
  "id, slug, name, description, kind, visibility, join_method, audience_profile_types, eligibility, eligible_profile_types, eligible_cohorts, default_notification_level, identity_policy, posting_policy, icon_path, cover_path, member_count" as const;
const GROUP_DETAIL_COLUMNS = `${GROUP_COLUMNS}, hide_staff_roles` as const;
/** `create_group`이 비공개 그룹에 붙이는 임의 주소(7바이트 hex). 사용자 지정 주소는 15자까지라 겹칠 수 있다. */
const GENERATED_SLUG_PATTERN = /^[0-9a-f]{14}$/;

interface MembershipWithGroup {
  role: GroupMemberRole;
  pinned_at: string | null;
  groups: GroupSummary;
}

/**
 * 가입한 공식·비공식 그룹을 한 목록으로 읽는다(§7.2). 정렬은 화면이 `sortGroupHomeItems`로 한다.
 * 가입하지 않은 그룹은 목록에 없다. 공식 그룹도 가입 대상이면 이미 멤버다.
 */
export async function loadGroupHome(): Promise<GroupHomeItem[]> {
  const supabase = getSupabase();
  const [membershipsResult, lastPostsResult] = await Promise.all([
    supabase
      .from("group_memberships")
      .select(`role, pinned_at, groups!inner(${GROUP_COLUMNS})`),
    supabase.rpc("get_my_group_last_posted_at"),
  ]);
  if (membershipsResult.error) throw membershipsResult.error;
  if (lastPostsResult.error) throw lastPostsResult.error;

  const memberships = membershipsResult.data as MembershipWithGroup[];
  // 최신 글이 없는 그룹은 `null`로 온다. 생성 타입은 `returns table` 열을 non-null로 적는다.
  const lastPostedAt = new Map<string, string | null>(
    (lastPostsResult.data ?? []).map((row) => [
      row.group_id,
      row.last_posted_at,
    ]),
  );
  const urls = await createGroupMediaUrls(
    memberships.map((membership) => membership.groups.icon_path),
  );
  return memberships.map(({ groups: group, role, pinned_at }) => ({
    ...group,
    group_id: group.id,
    membership_state: "member",
    member_role: role,
    pinned_at,
    last_posted_at: lastPostedAt.get(group.id) ?? null,
    icon_path: group.icon_path ? (urls.get(group.icon_path) ?? null) : null,
    cover_path: null,
  }));
}

export async function loadGroupNewPostCounts(): Promise<GroupNewPostCounts> {
  const { data, error } = await getSupabase().rpc(
    "get_my_group_new_post_counts",
  );
  if (error) throw error;
  return Object.fromEntries(
    (data ?? []).map((count) => [count.group_id, count.new_post_count]),
  );
}

const DISCOVERY_PAGE_SIZE = 12;

export async function discoverGroups({
  query,
  includeJoined,
  cursor,
}: {
  query: string;
  includeJoined: boolean;
  cursor?: GroupDiscoveryCursor | null;
}): Promise<GroupDiscoveryPage> {
  const { data, error } = await getSupabase().rpc("discover_groups", {
    p_query: query,
    p_include_joined: includeJoined,
    p_after_rank: cursor?.rank,
    p_after_member_count: cursor?.memberCount,
    p_after_id: cursor?.groupId,
    p_limit: DISCOVERY_PAGE_SIZE + 1,
  });
  if (error) throw error;

  const rows = (data ?? []) as DiscoverGroupItem[];
  const groups = rows.slice(0, DISCOVERY_PAGE_SIZE);
  const lastGroup = groups.at(-1);
  const nextCursor =
    rows.length > DISCOVERY_PAGE_SIZE && lastGroup
      ? {
          rank: lastGroup.sort_rank,
          memberCount: lastGroup.member_count,
          groupId: lastGroup.group_id,
        }
      : null;

  const urls = await createGroupMediaUrls(
    groups.flatMap((group) => [group.icon_path, group.cover_path]),
  );
  return {
    groups: groups.map((group) => ({
      ...group,
      icon_path: group.icon_path ? (urls.get(group.icon_path) ?? null) : null,
      cover_path: group.cover_path
        ? (urls.get(group.cover_path) ?? null)
        : null,
    })),
    nextCursor,
  };
}

/**
 * `onFound`는 그룹 행을 찾은 직후, 아이콘·커버 서명을 기다리기 전에 불린다. 그룹 ID만 있으면 되는
 * 다음 요청(게시물 목록 등)을 서명 왕복과 겹쳐 띄우는 데 쓴다. 미리보기(RLS에 가려진 그룹)에는 부르지 않는다.
 */
export async function loadGroupDetail(
  slug: string,
  options: {
    onFound?: (
      group: Pick<GroupDetail, "group_id" | "membership_state">,
    ) => void;
  } = {},
): Promise<GroupDetail | null> {
  const supabase = getSupabase();
  // 미리보기는 그룹 행이 RLS에 가려질 때만 쓰지만, 행 조회를 기다렸다가 부르면 순차 요청이 된다.
  // 비공개 그룹은 언제나 임의 주소라, 그 모양의 주소에만 처음부터 함께 묻는다. 공개 대상 밖의
  // 공개 그룹은 사용자 지정 주소일 수 있어 행이 없을 때 한 번 더 묻는다(§7.4).
  const [groupResult, membershipResult, requestResult, preview] =
    await Promise.all([
      supabase
        .from("groups")
        .select(GROUP_DETAIL_COLUMNS)
        .eq("slug", slug)
        .maybeSingle(),
      supabase
        .from("group_memberships")
        .select("role, pinned_at, groups!inner(slug)")
        .eq("groups.slug", slug)
        .maybeSingle(),
      supabase
        .from("group_join_requests")
        .select("requested_at, groups!inner(slug)")
        .eq("groups.slug", slug)
        .maybeSingle(),
      GENERATED_SLUG_PATTERN.test(slug)
        ? loadGroupLinkPreview(slug)
        : Promise.resolve(null),
    ]);

  if (groupResult.error) throw groupResult.error;
  if (membershipResult.error) throw membershipResult.error;
  if (requestResult.error) throw requestResult.error;
  if (!groupResult.data) {
    return GENERATED_SLUG_PATTERN.test(slug)
      ? preview
      : loadGroupLinkPreview(slug);
  }

  const membership = membershipResult.data;
  const request = requestResult.data;
  const membershipState = membership
    ? "member"
    : request
      ? "requested"
      : "none";
  options.onFound?.({
    group_id: groupResult.data.id,
    membership_state: membershipState,
  });
  const urls = await createGroupMediaUrls([
    groupResult.data.icon_path,
    groupResult.data.cover_path,
  ]);
  return {
    ...groupResult.data,
    icon_path: groupResult.data.icon_path
      ? (urls.get(groupResult.data.icon_path) ?? null)
      : null,
    cover_path: groupResult.data.cover_path
      ? (urls.get(groupResult.data.cover_path) ?? null)
      : null,
    group_id: groupResult.data.id,
    membership_state: membershipState,
    member_role: membership?.role ?? null,
    pinned_at: membership?.pinned_at ?? null,
    requested_at: request?.requested_at ?? null,
    access: "full",
  };
}

/**
 * RLS에 가려진 비공식 그룹을 주소로 연 비멤버에게 줄 수 있는 만큼만 상세 모양으로 채운다.
 * 비공개 그룹은 초대 미리보기와 같은 정보를(§7.5), 공개 대상 밖의 공개 그룹은 공개 대상만 준다(§7.4).
 * 이미지와 명부는 없다.
 */
async function loadGroupLinkPreview(slug: string): Promise<GroupDetail | null> {
  const { data, error } = await getSupabase()
    .rpc("get_group_link_preview", { p_slug: slug })
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;

  // 생성 타입은 `returns table` 열을 모두 non-null로 적지만, 공개 대상 밖이면 이름·설명·정책·인원이
  // `null`로 온다. 화면은 `access`를 보고 공개 대상만 안내하므로 문자열·숫자 자리만 채워 둔다.
  const preview: Partial<typeof data> = data;
  const requestedAt = data.requested_at as string | null;
  return {
    id: data.group_id,
    group_id: data.group_id,
    slug: data.slug,
    name: preview.name ?? "",
    description: preview.description ?? "",
    kind: "unofficial",
    visibility: data.visibility,
    join_method: data.join_method,
    audience_profile_types: data.audience_profile_types,
    eligibility: null,
    eligible_profile_types: null,
    eligible_cohorts: null,
    default_notification_level: "all",
    identity_policy: data.identity_policy,
    posting_policy: data.posting_policy,
    icon_path: null,
    cover_path: null,
    member_count: preview.member_count ?? 0,
    hide_staff_roles: false,
    membership_state: requestedAt ? "requested" : "none",
    member_role: null,
    pinned_at: null,
    requested_at: requestedAt,
    access: data.audience_allowed ? "preview" : "audience_only",
  };
}

export async function listGroupMembers(
  groupId: string,
  query = "",
  cursor: GroupMemberCursor | null = null,
): Promise<GroupMemberPage> {
  const pageSize = 30;
  const { data, error } = await getSupabase().rpc("list_group_members", {
    p_group_id: groupId,
    p_query: query,
    p_after_role: cursor?.role,
    p_after_joined_at: cursor?.joinedAt,
    p_after_membership_id: cursor?.membershipId,
    p_limit: pageSize + 1,
  });
  if (error) throw error;

  const rows = (data ?? []) as Omit<GroupMember, "avatar_url">[];
  const members = await signAvatars(rows.slice(0, pageSize));
  const last = members.at(-1);
  return {
    members,
    nextCursor:
      rows.length > pageSize && last
        ? {
            role: last.role,
            joinedAt: last.joined_at,
            membershipId: last.membership_id,
          }
        : null,
  };
}

export async function listGroupJoinRequests(
  groupId: string,
): Promise<GroupJoinRequest[]> {
  const { data, error } = await getSupabase().rpc("list_group_join_requests", {
    p_group_id: groupId,
  });
  if (error) throw error;
  return signAvatars(data ?? []);
}

/** 명부·가입 신청 아바타를 한 배치로 서명한다. `avatar_path`는 두고 `avatar_url`만 채우므로 멱등하다. */
async function signAvatars<T extends { avatar_path: string | null }>(
  rows: T[],
): Promise<(T & { avatar_url: string | null })[]> {
  const urls = await createProfileMediaUrls(rows.map((row) => row.avatar_path));
  return rows.map((row) => ({
    ...row,
    avatar_url: row.avatar_path ? (urls.get(row.avatar_path) ?? null) : null,
  }));
}

/** 그룹의 살아 있는 초대 링크(없거나 만료면 null). 발급과 분리해 설정 화면을 열 때마다 링크가 바뀌지 않게 한다. */
export async function getGroupInvite(
  groupId: string,
): Promise<GroupInvite | null> {
  const { data, error } = await getSupabase().rpc("get_group_invite", {
    p_group_id: groupId,
  });
  if (error) throw error;
  return data?.[0] ?? null;
}

/** 초대 토큰의 그룹 미리보기(없거나 만료면 null). RLS가 비멤버에게 비공개 그룹을 숨겨 이 definer RPC가 필요하다. */
export async function getGroupInvitePreview(
  token: string,
): Promise<GroupInvitePreview | null> {
  const { data, error } = await getSupabase().rpc("get_group_invite_preview", {
    p_token: token,
  });
  if (error) throw error;
  return data?.[0] ?? null;
}

/**
 * 가입 대상을 바꾸면 자동 가입·제거될 인원(§7.14). 그룹을 만들기 전이면 `groupId`를 비운다(§7.7).
 * 앱 관리자만 부를 수 있다.
 */
export async function previewOfficialGroupEligibility(
  groupId: string | null,
  values: OfficialGroupEligibilityValues,
): Promise<OfficialGroupEligibilityChange> {
  const { data, error } = await getSupabase().rpc(
    "preview_official_group_eligibility",
    { p_group_id: sqlNull(groupId), ...eligibilityArgs(values) },
  );
  if (error) throw error;
  const counts = data?.[0];
  return {
    addedCount: counts?.added_count ?? 0,
    removedCount: counts?.removed_count ?? 0,
  };
}

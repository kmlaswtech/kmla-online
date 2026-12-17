import type { Database } from "~/shared/supabase/database.types";

type GroupRow = Database["public"]["Tables"]["groups"]["Row"];
type GroupDiscoverRow =
  Database["public"]["Functions"]["discover_groups"]["Returns"][number];

export type GroupKind = Database["public"]["Enums"]["group_kind"];
export type GroupVisibility = Database["public"]["Enums"]["group_visibility"];
export type GroupJoinMethod = Database["public"]["Enums"]["group_join_method"];
export type GroupEligibility = Database["public"]["Enums"]["group_eligibility"];
export type GroupNotificationLevel =
  Database["public"]["Enums"]["group_notification_level"];
export type GroupIdentityPolicy =
  Database["public"]["Enums"]["group_identity_policy"];
export type GroupPostingPolicy =
  Database["public"]["Enums"]["group_posting_policy"];
export type GroupMemberRole = Database["public"]["Enums"]["group_member_role"];
export type GroupProfileType = Database["public"]["Enums"]["profile_type"];
/** 초대 링크가 허용하는 사용자 유형(§7.6). 공개 대상·가입 대상과 같은 값을 쓴다. */
export type GroupInviteProfileType = GroupProfileType;

export type GroupMembershipState = "member" | "requested" | "none";

export type GroupSummary = Pick<
  GroupRow,
  | "id"
  | "slug"
  | "name"
  | "description"
  | "kind"
  | "visibility"
  | "join_method"
  | "audience_profile_types"
  | "eligibility"
  | "eligible_profile_types"
  | "eligible_cohorts"
  | "default_notification_level"
  | "identity_policy"
  | "posting_policy"
  | "icon_path"
  | "cover_path"
  | "member_count"
>;

/** `icon_path`·`cover_path`는 Storage 경로다. 화면은 `useGroupMediaUrl`로 URL을 얻는다. */
export type GroupHomeItem = GroupSummary & {
  group_id: GroupRow["id"];
  /** 그룹의 최신 게시물 발행 시각. 목록 정렬에만 쓴다(§7.3). */
  last_posted_at: string | null;
  membership_state: GroupMembershipState;
  member_role: GroupMemberRole | null;
  pinned_at: string | null;
};

/** 그룹 ID별 새 게시물 수(§7.19). 0인 그룹도 들어 있고, 가입하지 않은 그룹은 없다. */
export type GroupNewPostCounts = Record<string, number>;

export type DiscoverGroupItem = Omit<
  GroupDiscoverRow,
  | "membership_state"
  | "icon_path"
  | "cover_path"
  | "member_role"
  | "requested_at"
> & {
  membership_state: GroupMembershipState;
  icon_path: string | null;
  cover_path: string | null;
  member_role: GroupMemberRole | null;
  requested_at: string | null;
};

export interface GroupDiscoveryCursor {
  rank: number;
  memberCount: number;
  groupId: string;
}

export interface GroupDiscoveryPage {
  groups: DiscoverGroupItem[];
  nextCursor: GroupDiscoveryCursor | null;
}

export interface GroupMemberCursor {
  role: GroupMemberRole;
  joinedAt: string;
  membershipId: string;
}

export interface GroupMemberPage {
  members: GroupMember[];
  nextCursor: GroupMemberCursor | null;
}

/**
 * 그룹 상세를 얼마나 볼 수 있는지. `preview`는 비공개 그룹을 주소로 연 비멤버의 초대 미리보기 수준이고,
 * `audience_only`는 공개 대상 밖의 공개 그룹이라 공개 대상만 안내한다(§7.4, §7.5).
 */
export type GroupDetailAccess = "full" | "preview" | "audience_only";

export type GroupDetail = GroupSummary & {
  access: GroupDetailAccess;
  group_id: GroupRow["id"];
  hide_staff_roles: boolean;
  membership_state: GroupMembershipState;
  member_role: GroupMemberRole | null;
  requested_at: string | null;
  pinned_at: string | null;
};

export interface CreateGroupValues {
  kind: GroupKind;
  name: string;
  description: string;
  slug: string;
  /** 비공식 그룹만 쓴다(§7.5). */
  visibility: GroupVisibility;
  joinMethod: GroupJoinMethod;
  audienceProfileTypes: GroupProfileType[];
  /** 공식 그룹만 쓴다(§7.1). */
  eligibility: GroupEligibility;
  eligibleProfileTypes: GroupProfileType[];
  /** 입력한 그대로의 기수 목록. 제출할 때 `parseCohortList`로 읽는다. */
  eligibleCohorts: string;
  defaultNotificationLevel: GroupNotificationLevel;
  identityPolicy: GroupIdentityPolicy;
  postingPolicy: GroupPostingPolicy;
  hideStaffRoles: boolean;
}

/** Presentation-safe member row returned by `list_group_members`. */
export interface GroupMember {
  membership_id: string;
  role: GroupMemberRole;
  joined_at: string;
  cohort: number | null;
  is_returning_student: boolean;
  pub_id: string;
  name: string;
  avatar_path: string | null;
  /** 서명된 아바타 URL. 화면은 이쪽만 읽는다. */
  avatar_url: string | null;
  /** 공식 그룹의 앱 관리자라 역할을 바꿀 수 없다(ADR-0004). 역할을 관리하는 사람에게만 참이다. */
  role_locked: boolean;
}

/** Presentation-safe pending request returned by `list_group_join_requests`. */
export interface GroupJoinRequest {
  request_id: string;
  requested_at: string;
  cohort: number | null;
  is_returning_student: boolean;
  pub_id: string;
  name: string;
  avatar_path: string | null;
  /** 서명된 아바타 URL. 화면은 이쪽만 읽는다. */
  avatar_url: string | null;
}

/** 그룹당 하나만 살아 있는 초대 링크. 재발급하면 이전 토큰은 사라진다. */
export type GroupInvite =
  Database["public"]["Functions"]["get_group_invite"]["Returns"][number];

/** 링크를 받은 사람에게 보일 그룹 정보. 아이콘·커버가 없는 건 저장소 정책이 비멤버에게 이미지를 주지 않기 때문이다. */
export type GroupInvitePreview =
  Database["public"]["Functions"]["get_group_invite_preview"]["Returns"][number];

export interface UpdateGroupSettingsValues {
  name: string;
  description: string;
  /** 공식 그룹은 공개 여부·가입 방식·공개 대상이 없어 `null`이다. */
  visibility: GroupVisibility | null;
  joinMethod: GroupJoinMethod | null;
  audienceProfileTypes: GroupProfileType[] | null;
  defaultNotificationLevel: GroupNotificationLevel;
  identityPolicy: GroupIdentityPolicy;
  postingPolicy: GroupPostingPolicy;
  hideStaffRoles: boolean;
}

/** 공식 그룹 가입 대상(§7.1). 앱 관리자만 바꾼다. */
export interface OfficialGroupEligibilityValues {
  eligibility: GroupEligibility;
  profileTypes: GroupProfileType[];
  cohorts: number[];
}

/** 비공식 그룹으로 전환할 때 고르는 공개 여부·가입 방식·공개 대상(§7.21). */
export interface UnofficialGroupAccessValues {
  visibility: GroupVisibility;
  joinMethod: GroupJoinMethod;
  /** 공개 그룹에만 있다. 비공개 그룹은 `null`이다. */
  audienceProfileTypes: GroupProfileType[] | null;
}

/** 가입 대상을 바꿀 때 자동 가입·제거될 인원. */
export interface OfficialGroupEligibilityChange {
  addedCount: number;
  removedCount: number;
}

export type GroupMediaSlot = Database["public"]["Enums"]["group_media_slot"];

export type CreateGroupField = keyof CreateGroupValues | "form";
export type CreateGroupErrors = Partial<Record<CreateGroupField, string>>;

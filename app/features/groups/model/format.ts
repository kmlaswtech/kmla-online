import type {
  GroupEligibility,
  GroupIdentityPolicy,
  GroupInviteProfileType,
  GroupJoinMethod,
  GroupKind,
  GroupMemberRole,
  GroupNotificationLevel,
  GroupPostingPolicy,
  GroupProfileType,
  GroupVisibility,
} from "~/features/groups/model/types";

const VISIBILITY_LABELS: Record<GroupVisibility, string> = {
  public: "공개",
  private: "비공개",
};

const JOIN_METHOD_LABELS: Record<GroupJoinMethod, string> = {
  open: "자유 가입",
  approval: "승인 가입",
};

const NOTIFICATION_LEVEL_LABELS: Record<GroupNotificationLevel, string> = {
  all: "전체",
  direct: "직접 관련",
};

const IDENTITY_POLICY_LABELS: Record<GroupIdentityPolicy, string> = {
  identified: "실명 활동",
  optional_anonymous: "익명 선택",
};

const POSTING_POLICY_LABELS: Record<GroupPostingPolicy, string> = {
  members: "모든 멤버",
  staff: "운영진만",
};

const MEMBER_ROLE_LABELS: Record<GroupMemberRole, string> = {
  owner: "소유자",
  admin: "관리자",
  manager: "매니저",
  member: "멤버",
};

const INVITE_PROFILE_TYPE_LABELS: Record<GroupInviteProfileType, string> = {
  student: "재학생",
  alumni: "졸업생",
  teacher: "교사",
};

export function getGroupVisibilityLabel(visibility: GroupVisibility): string {
  return VISIBILITY_LABELS[visibility];
}

export function getGroupJoinMethodLabel(method: GroupJoinMethod): string {
  return JOIN_METHOD_LABELS[method];
}

export function getGroupNotificationLevelLabel(
  level: GroupNotificationLevel,
): string {
  return NOTIFICATION_LEVEL_LABELS[level];
}

/** `재학생·졸업생`처럼 사용자 유형 목록을 한 줄로 쓴다. */
export function formatGroupProfileTypes(
  types: readonly GroupProfileType[],
): string {
  return types.map((type) => INVITE_PROFILE_TYPE_LABELS[type]).join("·");
}

/** 공식 그룹 가입 대상을 한 줄로 쓴다(§7.1). 예: `전체`, `재학생`, `29·30기`. */
export function formatOfficialGroupEligibility(group: {
  eligibility: GroupEligibility | null;
  eligible_profile_types: readonly GroupProfileType[] | null;
  eligible_cohorts: readonly number[] | null;
}): string {
  if (group.eligibility === "profile_types") {
    return formatGroupProfileTypes(group.eligible_profile_types ?? []);
  }
  if (group.eligibility === "cohorts") {
    return `${(group.eligible_cohorts ?? []).join("·")}기`;
  }
  return "전체";
}

export function getGroupIdentityPolicyLabel(
  policy: GroupIdentityPolicy,
): string {
  return IDENTITY_POLICY_LABELS[policy];
}

export function getGroupPostingPolicyLabel(policy: GroupPostingPolicy): string {
  return POSTING_POLICY_LABELS[policy];
}

export function getGroupMemberRoleLabel(role: GroupMemberRole): string {
  return MEMBER_ROLE_LABELS[role];
}

export function getGroupKindLabel(kind: GroupKind): string {
  return kind === "official" ? "공식 그룹" : "비공식 그룹";
}

export function getGroupInviteProfileTypeLabel(
  type: GroupInviteProfileType,
): string {
  return INVITE_PROFILE_TYPE_LABELS[type];
}

export function normalizeGroupSearchInput(value: string): string {
  return value.normalize("NFC").trim();
}

export function hasMinimumGroupSearchLength(value: string): boolean {
  return Array.from(normalizeGroupSearchInput(value)).length >= 1;
}

export function getGroupErrorMessage(error: unknown): string {
  if (!error || typeof error !== "object") return "요청을 처리하지 못했습니다.";

  const candidate = error as { code?: string; message?: string };
  if (candidate.code === "23505") {
    if (candidate.message?.includes("groups_official_name_unique_idx")) {
      return "같은 이름의 공식 그룹이 있습니다. 그룹 이름을 먼저 바꿔 주세요.";
    }
    return "이미 사용 중인 그룹 이름 또는 주소입니다.";
  }
  if (candidate.code === "23514" || candidate.code === "22023") {
    if (candidate.message?.includes("invite lifetime")) {
      return "초대 링크 기한은 1시간에서 2주 사이여야 합니다.";
    }
    if (candidate.message?.includes("invite must allow")) {
      return "가입 가능한 사용자 유형을 하나 이상 선택해 주세요.";
    }
    if (candidate.message?.includes("private groups require approval")) {
      return "비공개 그룹은 승인 가입만 쓸 수 있습니다.";
    }
    if (candidate.message?.includes("audience type")) {
      return "공개 대상을 하나 이상 선택해 주세요.";
    }
    if (candidate.message?.includes("target needs")) {
      return "가입 대상을 다시 확인해 주세요.";
    }
    return "입력한 그룹 정보를 다시 확인해 주세요.";
  }
  if (candidate.code === "42501") {
    if (candidate.message?.includes("app administrators keep")) {
      return "앱 관리자의 공식 그룹 역할은 바꿀 수 없습니다.";
    }
    return "이 작업을 수행할 권한이 없습니다.";
  }
  if (candidate.code === "P0002") {
    if (candidate.message?.includes("invite not found")) {
      return "사용할 수 없는 초대 링크입니다.";
    }
    return "그룹을 찾을 수 없습니다.";
  }
  // 55000은 "지금 이 그룹의 상태에서는 안 된다"는 뜻이라 이유마다 다른 조치가 필요하다.
  if (candidate.code === "55000") {
    if (candidate.message?.includes("pending join requests")) {
      return "가입 요청을 모두 처리한 뒤에 바꿀 수 있습니다.";
    }
    if (candidate.message?.includes("become private")) {
      return "공개된 그룹은 비공개로 바꿀 수 없습니다.";
    }
    if (candidate.message?.includes("official groups cannot be deleted")) {
      return "공식 그룹은 삭제할 수 없습니다.";
    }
    if (candidate.message?.includes("invite expired")) {
      return "기한이 지난 초대 링크입니다.";
    }
    if (candidate.message?.includes("does not accept join requests")) {
      return "이 그룹은 지금 가입 요청을 받지 않습니다.";
    }
    if (candidate.message?.includes("cannot be invited to")) {
      return "공식 그룹은 초대 링크를 쓰지 않습니다.";
    }
    return "지금은 이 설정을 바꿀 수 없습니다.";
  }

  return "잠시 후 다시 시도해 주세요.";
}

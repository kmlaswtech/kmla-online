import type {
  CreateGroupErrors,
  CreateGroupValues,
  GroupEligibility,
  GroupIdentityPolicy,
  GroupJoinMethod,
  GroupKind,
  GroupNotificationLevel,
  GroupPostingPolicy,
  GroupProfileType,
  GroupVisibility,
  OfficialGroupEligibilityValues,
  UnofficialGroupAccessValues,
  UpdateGroupSettingsValues,
} from "~/features/groups/model/types";

const GROUP_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{2,13}[a-z0-9]$/;
const RESERVED_GROUP_SLUGS = new Set(["create", "discover"]);
const GROUP_KINDS = new Set<GroupKind>(["official", "unofficial"]);
const VISIBILITIES = new Set<GroupVisibility>(["public", "private"]);
const JOIN_METHODS = new Set<GroupJoinMethod>(["open", "approval"]);
const ELIGIBILITIES = new Set<GroupEligibility>([
  "everyone",
  "profile_types",
  "cohorts",
]);
const NOTIFICATION_LEVELS = new Set<GroupNotificationLevel>(["all", "direct"]);
const IDENTITY_POLICIES = new Set<GroupIdentityPolicy>([
  "identified",
  "optional_anonymous",
]);
const POSTING_POLICIES = new Set<GroupPostingPolicy>(["members", "staff"]);
/** 정렬 순서는 DB enum과 같다. 서버도 같은 순서로 정규화한다. */
export const GROUP_PROFILE_TYPES: readonly GroupProfileType[] = [
  "student",
  "alumni",
  "teacher",
];
const COHORT_PATTERN = /^\d{1,3}$/;
const MIN_COHORT = 1;
const MAX_COHORT = 100;

function formText(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

/** 체크박스 목록을 DB enum 순서로 정리한다. 모르는 값은 버린다. */
export function readProfileTypes(
  formData: FormData,
  key: string,
): GroupProfileType[] {
  const selected = new Set(formData.getAll(key));
  return GROUP_PROFILE_TYPES.filter((type) => selected.has(type));
}

/**
 * 쉼표나 공백으로 나눈 기수 목록을 오름차순으로 읽는다. 하나라도 기수가 아니면 `null`이다.
 * 잘못 친 기수를 조용히 버리면 의도와 다른 사람들이 자동 가입되기 때문이다(§7.1).
 */
export function parseCohortList(value: string): number[] | null {
  const cohorts = new Set<number>();
  for (const token of value.split(/[\s,]+/)) {
    if (!token) continue;
    if (!COHORT_PATTERN.test(token)) return null;
    const cohort = Number(token);
    if (cohort < MIN_COHORT || cohort > MAX_COHORT) return null;
    cohorts.add(cohort);
  }
  return [...cohorts].sort((left, right) => left - right);
}

export function readCreateGroupForm(formData: FormData): CreateGroupValues {
  return {
    kind: formText(formData, "kind") as GroupKind,
    name: formText(formData, "name"),
    description: formText(formData, "description"),
    slug: formText(formData, "slug").toLowerCase(),
    visibility: (formText(formData, "visibility") ||
      "private") as GroupVisibility,
    joinMethod: (formText(formData, "joinMethod") ||
      "approval") as GroupJoinMethod,
    audienceProfileTypes: readProfileTypes(formData, "audienceProfileTypes"),
    eligibility: (formText(formData, "eligibility") ||
      "profile_types") as GroupEligibility,
    eligibleProfileTypes: readProfileTypes(formData, "eligibleProfileTypes"),
    eligibleCohorts: formText(formData, "eligibleCohorts"),
    defaultNotificationLevel: (formText(formData, "defaultNotificationLevel") ||
      "all") as GroupNotificationLevel,
    identityPolicy: formText(formData, "identityPolicy") as GroupIdentityPolicy,
    postingPolicy: (formText(formData, "postingPolicy") ||
      "members") as GroupPostingPolicy,
    hideStaffRoles: formData.get("hideStaffRoles") === "true",
  };
}

/** 사용자 지정 주소는 공식 그룹과 공개 비공식 그룹만 쓴다(§7.7). */
export function canUseCustomGroupSlug(
  kind: GroupKind,
  visibility: GroupVisibility,
): boolean {
  return kind === "official" || visibility === "public";
}

/**
 * 공식 그룹 가입 대상 입력을 RPC 값으로 읽는다(§7.1). 고른 종류가 쓰는 목록만 남기고, 아무도 가리키지
 * 않으면 어느 입력란이 왜 틀렸는지 돌려준다. 생성 폼, 설정 카드, 상세 route가 함께 쓴다.
 */
export function readOfficialEligibility(input: {
  eligibility: GroupEligibility;
  profileTypes: readonly GroupProfileType[];
  cohorts: string;
}):
  | { values: OfficialGroupEligibilityValues }
  | {
      field: "eligibility" | "eligibleProfileTypes" | "eligibleCohorts";
      error: string;
    } {
  if (!ELIGIBILITIES.has(input.eligibility)) {
    return { field: "eligibility", error: "가입 대상을 선택해 주세요." };
  }
  if (input.eligibility === "profile_types") {
    if (input.profileTypes.length === 0) {
      return {
        field: "eligibleProfileTypes",
        error: "사용자 유형을 하나 이상 선택해 주세요.",
      };
    }
    return {
      values: {
        eligibility: "profile_types",
        profileTypes: [...input.profileTypes],
        cohorts: [],
      },
    };
  }
  if (input.eligibility === "cohorts") {
    const cohorts = parseCohortList(input.cohorts);
    if (cohorts === null) {
      return {
        field: "eligibleCohorts",
        error: "기수는 1부터 100 사이의 숫자로 입력해 주세요.",
      };
    }
    if (cohorts.length === 0) {
      return {
        field: "eligibleCohorts",
        error: "기수를 하나 이상 입력해 주세요.",
      };
    }
    return { values: { eligibility: "cohorts", profileTypes: [], cohorts } };
  }
  return { values: { eligibility: "everyone", profileTypes: [], cohorts: [] } };
}

/** `eligibility`, `eligibleProfileTypes`, `eligibleCohorts` 필드를 가진 폼을 읽는다. */
export function readOfficialEligibilityForm(formData: FormData) {
  return readOfficialEligibility({
    eligibility: formText(formData, "eligibility") as GroupEligibility,
    profileTypes: readProfileTypes(formData, "eligibleProfileTypes"),
    cohorts: formText(formData, "eligibleCohorts"),
  });
}

/** `visibility`, `joinMethod`, `audienceProfileTypes` 필드를 가진 폼을 읽는다(§7.5). */
export function readUnofficialAccessForm(
  formData: FormData,
): { values: UnofficialGroupAccessValues } | { error: string } {
  const visibility = formText(formData, "visibility") as GroupVisibility;
  const joinMethod = formText(formData, "joinMethod") as GroupJoinMethod;
  if (!VISIBILITIES.has(visibility) || !JOIN_METHODS.has(joinMethod)) {
    return { error: "공개 여부와 가입 방식을 선택해 주세요." };
  }
  if (visibility === "private" && joinMethod === "open") {
    return { error: "비공개 그룹은 승인 가입만 쓸 수 있습니다." };
  }
  if (visibility === "private") {
    return { values: { visibility, joinMethod, audienceProfileTypes: null } };
  }
  const audienceProfileTypes = readProfileTypes(
    formData,
    "audienceProfileTypes",
  );
  if (audienceProfileTypes.length === 0) {
    return { error: "공개 대상을 하나 이상 선택해 주세요." };
  }
  return { values: { visibility, joinMethod, audienceProfileTypes } };
}

function validateOfficialTarget(
  values: CreateGroupValues,
  errors: CreateGroupErrors,
): void {
  const target = readOfficialEligibility({
    eligibility: values.eligibility,
    profileTypes: values.eligibleProfileTypes,
    cohorts: values.eligibleCohorts,
  });
  if ("error" in target) errors[target.field] = target.error;
}

function validateUnofficialAccess(
  values: CreateGroupValues,
  errors: CreateGroupErrors,
): void {
  if (!VISIBILITIES.has(values.visibility)) {
    errors.visibility = "공개 여부를 선택해 주세요.";
  }
  if (!JOIN_METHODS.has(values.joinMethod)) {
    errors.joinMethod = "가입 방식을 선택해 주세요.";
  } else if (values.visibility === "private" && values.joinMethod === "open") {
    errors.joinMethod = "비공개 그룹은 승인 가입만 쓸 수 있습니다.";
  }
  if (
    values.visibility === "public" &&
    values.audienceProfileTypes.length === 0
  ) {
    errors.audienceProfileTypes = "공개 대상을 하나 이상 선택해 주세요.";
  }
}

export function validateCreateGroup(
  values: CreateGroupValues,
): CreateGroupErrors {
  const errors: CreateGroupErrors = {};

  if (!GROUP_KINDS.has(values.kind)) errors.kind = "그룹 종류를 선택해 주세요.";
  if (values.name.length < 1 || values.name.length > 50) {
    errors.name = "그룹 이름은 1자 이상 50자 이하로 입력해 주세요.";
  }
  if (values.description.length > 2000) {
    errors.description = "그룹 설명은 2,000자 이하로 입력해 주세요.";
  }
  if (values.kind === "official") {
    validateOfficialTarget(values, errors);
  } else {
    validateUnofficialAccess(values, errors);
  }
  if (!NOTIFICATION_LEVELS.has(values.defaultNotificationLevel)) {
    errors.defaultNotificationLevel = "알림 기본값을 선택해 주세요.";
  }
  if (!IDENTITY_POLICIES.has(values.identityPolicy)) {
    errors.identityPolicy = "실명·익명 설정을 선택해 주세요.";
  }
  if (!POSTING_POLICIES.has(values.postingPolicy)) {
    errors.postingPolicy = "글쓰기 정책을 선택해 주세요.";
  }

  if (values.slug && !canUseCustomGroupSlug(values.kind, values.visibility)) {
    errors.slug = "비공개 그룹의 주소는 안전한 임의 주소로 생성됩니다.";
  } else if (
    values.slug &&
    (!GROUP_SLUG_PATTERN.test(values.slug) ||
      RESERVED_GROUP_SLUGS.has(values.slug))
  ) {
    errors.slug = "주소는 영문 소문자, 숫자, 하이픈으로 된 4~15자여야 합니다.";
  }

  return errors;
}

export function hasGroupFormErrors(errors: CreateGroupErrors): boolean {
  return Object.keys(errors).length > 0;
}

/** 그룹 설정 화면의 행. 각 행은 자기 값만 바꾸고 나머지는 숨은 입력으로 그대로 보낸다. */
export type GroupSettingsSection =
  "basic" | "access" | "identity" | "posting" | "staffRoles" | "notification";

const SETTINGS_SECTIONS = new Set<string>([
  "basic",
  "access",
  "identity",
  "posting",
  "staffRoles",
  "notification",
]);
const INVALID_SETTINGS = { error: "그룹 설정을 다시 확인해 주세요." } as const;

function optionalEnum<T extends string>(
  value: FormDataEntryValue | null,
  allowed: ReadonlySet<T>,
): T | null | undefined {
  if (value === null || value === "") return null;
  return typeof value === "string" && allowed.has(value as T)
    ? (value as T)
    : undefined;
}

/**
 * 그룹 설정 제출을 읽는다(§7.14). 공식 그룹은 공개 여부·가입 방식·공개 대상을 비워 보낸다.
 * 체크박스는 해제하면 값이 오지 않으므로, 그 행에서 보낸 것일 때만 꺼진 것으로 읽는다.
 */
export function readGroupSettingsForm(
  formData: FormData,
): { values: UpdateGroupSettingsValues } | { error: string } {
  const section = formData.get("settingsSection");
  const rawName = formData.get("name");
  const description = formData.get("description");
  const visibility = optionalEnum(formData.get("visibility"), VISIBILITIES);
  const joinMethod = optionalEnum(formData.get("joinMethod"), JOIN_METHODS);
  const level = formData.get("defaultNotificationLevel");
  const identityPolicy = formData.get("identityPolicy");
  const rawPosting = formData.get("postingPolicy");
  const postingPolicy =
    rawPosting === "staff"
      ? "staff"
      : rawPosting === "members" ||
          (rawPosting === null && section === "posting")
        ? "members"
        : null;
  const rawHide = formData.get("hideStaffRoles");
  const hideStaffRoles =
    rawHide === "true"
      ? true
      : rawHide === "false" || (rawHide === null && section === "staffRoles")
        ? false
        : null;

  if (
    typeof section !== "string" ||
    !SETTINGS_SECTIONS.has(section) ||
    typeof rawName !== "string" ||
    typeof description !== "string" ||
    visibility === undefined ||
    joinMethod === undefined ||
    (visibility === null) !== (joinMethod === null) ||
    !NOTIFICATION_LEVELS.has(level as GroupNotificationLevel) ||
    !IDENTITY_POLICIES.has(identityPolicy as GroupIdentityPolicy) ||
    postingPolicy === null ||
    hideStaffRoles === null
  ) {
    return INVALID_SETTINGS;
  }

  const name = rawName.trim();
  if (
    !name ||
    Array.from(name).length > 50 ||
    Array.from(description).length > 2000
  ) {
    return {
      error:
        "그룹 이름은 1자 이상 50자 이하, 설명은 2,000자 이하로 입력해 주세요.",
    };
  }
  if (visibility === "private" && joinMethod === "open") {
    return { error: "비공개 그룹은 승인 가입만 쓸 수 있습니다." };
  }
  const audienceProfileTypes =
    visibility === "public"
      ? readProfileTypes(formData, "audienceProfileTypes")
      : null;
  if (audienceProfileTypes?.length === 0) {
    return { error: "공개 대상을 하나 이상 선택해 주세요." };
  }

  return {
    values: {
      name,
      description,
      visibility,
      joinMethod,
      audienceProfileTypes,
      defaultNotificationLevel: level as GroupNotificationLevel,
      identityPolicy: identityPolicy as GroupIdentityPolicy,
      postingPolicy,
      hideStaffRoles,
    },
  };
}

import { describe, expect, it } from "vitest";

import type { CreateGroupValues } from "~/features/groups/model/types";
import {
  hasGroupFormErrors,
  parseCohortList,
  readCreateGroupForm,
  readGroupSettingsForm,
  readOfficialEligibility,
  validateCreateGroup,
} from "~/features/groups/model/validation";

const VALID_GROUP: CreateGroupValues = {
  kind: "unofficial",
  name: "메이커스 랩",
  description: "함께 만들고 배웁니다.",
  slug: "makers-lab",
  visibility: "public",
  joinMethod: "open",
  audienceProfileTypes: ["student", "alumni"],
  eligibility: "profile_types",
  eligibleProfileTypes: ["student"],
  eligibleCohorts: "",
  defaultNotificationLevel: "all",
  identityPolicy: "optional_anonymous",
  postingPolicy: "members",
  hideStaffRoles: false,
};

const VALID_OFFICIAL: CreateGroupValues = {
  ...VALID_GROUP,
  kind: "official",
  slug: "",
  eligibility: "cohorts",
  eligibleCohorts: "29, 30",
};

describe("group creation validation", () => {
  it("accepts a valid public group", () => {
    expect(validateCreateGroup(VALID_GROUP)).toEqual({});
  });

  it("accepts a public group that asks for approval", () => {
    expect(
      validateCreateGroup({ ...VALID_GROUP, joinMethod: "approval" }),
    ).toEqual({});
  });

  it("names invalid policy selections after the creation form fields", () => {
    const errors = validateCreateGroup({
      ...VALID_GROUP,
      slug: "",
      joinMethod: "" as CreateGroupValues["joinMethod"],
      identityPolicy: "" as CreateGroupValues["identityPolicy"],
    });

    expect(errors).toEqual({
      joinMethod: "가입 방식을 선택해 주세요.",
      identityPolicy: "실명·익명 설정을 선택해 주세요.",
    });
  });

  it("rejects free joining for a private group", () => {
    expect(
      validateCreateGroup({
        ...VALID_GROUP,
        slug: "",
        visibility: "private",
        joinMethod: "open",
      }).joinMethod,
    ).toBe("비공개 그룹은 승인 가입만 쓸 수 있습니다.");
  });

  it("requires an audience only for a public group", () => {
    expect(
      validateCreateGroup({ ...VALID_GROUP, audienceProfileTypes: [] })
        .audienceProfileTypes,
    ).toBe("공개 대상을 하나 이상 선택해 주세요.");
    expect(
      validateCreateGroup({
        ...VALID_GROUP,
        slug: "",
        visibility: "private",
        joinMethod: "approval",
        audienceProfileTypes: [],
      }),
    ).toEqual({});
  });

  it("rejects custom addresses for private groups", () => {
    const errors = validateCreateGroup({
      ...VALID_GROUP,
      visibility: "private",
      joinMethod: "approval",
    });

    expect(errors.slug).toMatch(/임의 주소/);
    expect(hasGroupFormErrors(errors)).toBe(true);
  });

  it("accepts an official group targeted by cohorts", () => {
    expect(validateCreateGroup(VALID_OFFICIAL)).toEqual({});
  });

  it("lets an official group use a custom address", () => {
    expect(
      validateCreateGroup({ ...VALID_OFFICIAL, slug: "notice-29" }),
    ).toEqual({});
  });

  it("requires the chosen official target to name someone", () => {
    expect(
      validateCreateGroup({ ...VALID_OFFICIAL, eligibleCohorts: " " })
        .eligibleCohorts,
    ).toBe("기수를 하나 이상 입력해 주세요.");
    expect(
      validateCreateGroup({ ...VALID_OFFICIAL, eligibleCohorts: "29, 2a" })
        .eligibleCohorts,
    ).toBe("기수는 1부터 100 사이의 숫자로 입력해 주세요.");
    expect(
      validateCreateGroup({
        ...VALID_OFFICIAL,
        eligibility: "profile_types",
        eligibleProfileTypes: [],
      }).eligibleProfileTypes,
    ).toBe("사용자 유형을 하나 이상 선택해 주세요.");
    expect(
      validateCreateGroup({
        ...VALID_OFFICIAL,
        eligibility: "everyone",
        eligibleCohorts: "",
      }),
    ).toEqual({});
  });

  it("rejects reserved, malformed, and overlong values", () => {
    expect(
      validateCreateGroup({ ...VALID_GROUP, slug: "discover" }).slug,
    ).toBeDefined();
    expect(
      validateCreateGroup({ ...VALID_GROUP, slug: "Bad Slug" }).slug,
    ).toBeDefined();
    expect(
      validateCreateGroup({ ...VALID_GROUP, name: "" }).name,
    ).toBeDefined();
    expect(
      validateCreateGroup({ ...VALID_GROUP, description: "가".repeat(2001) })
        .description,
    ).toBeDefined();
  });

  it("normalizes submitted text, address casing, and checkbox lists", () => {
    const formData = new FormData();
    formData.set("kind", "unofficial");
    formData.set("name", "  메이커스 랩  ");
    formData.set("description", "  설명  ");
    formData.set("slug", "Makers-Lab");
    formData.set("visibility", "public");
    formData.set("joinMethod", "approval");
    formData.append("audienceProfileTypes", "teacher");
    formData.append("audienceProfileTypes", "student");
    formData.set("defaultNotificationLevel", "direct");
    formData.set("identityPolicy", "identified");
    formData.set("postingPolicy", "staff");
    formData.set("hideStaffRoles", "true");

    expect(readCreateGroupForm(formData)).toEqual({
      kind: "unofficial",
      name: "메이커스 랩",
      description: "설명",
      slug: "makers-lab",
      visibility: "public",
      joinMethod: "approval",
      audienceProfileTypes: ["student", "teacher"],
      eligibility: "profile_types",
      eligibleProfileTypes: [],
      eligibleCohorts: "",
      defaultNotificationLevel: "direct",
      identityPolicy: "identified",
      postingPolicy: "staff",
      hideStaffRoles: true,
    });
  });

  it("reads an official target from the form", () => {
    const formData = new FormData();
    formData.set("kind", "official");
    formData.set("name", "29기 공지");
    formData.set("eligibility", "cohorts");
    formData.set("eligibleCohorts", "30, 29 29");
    formData.set("identityPolicy", "identified");

    expect(readCreateGroupForm(formData)).toMatchObject({
      kind: "official",
      eligibility: "cohorts",
      eligibleCohorts: "30, 29 29",
      defaultNotificationLevel: "all",
    });
  });
});

describe("cohort list input", () => {
  it("reads cohorts separated by commas or spaces in ascending order", () => {
    expect(parseCohortList("30, 29 31,29")).toEqual([29, 30, 31]);
  });

  it("rejects the whole list when any entry is not a cohort", () => {
    for (const input of ["0", "101", "2a", "29.5", "29, -1"]) {
      expect(parseCohortList(input)).toBeNull();
    }
    expect(parseCohortList(" , ")).toEqual([]);
  });
});

function settingsForm(entries: Record<string, string | string[]>): FormData {
  const formData = new FormData();
  const values: Record<string, string | string[]> = {
    settingsSection: "access",
    name: " 메이커스 랩 ",
    description: "설명",
    visibility: "public",
    joinMethod: "approval",
    audienceProfileTypes: ["teacher", "student"],
    defaultNotificationLevel: "direct",
    identityPolicy: "identified",
    postingPolicy: "members",
    hideStaffRoles: "false",
    ...entries,
  };
  for (const [key, value] of Object.entries(values)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      formData.append(key, item);
    }
  }
  return formData;
}

describe("group settings form", () => {
  it("reads an unofficial group's access settings", () => {
    expect(readGroupSettingsForm(settingsForm({}))).toEqual({
      values: {
        name: "메이커스 랩",
        description: "설명",
        visibility: "public",
        joinMethod: "approval",
        audienceProfileTypes: ["student", "teacher"],
        defaultNotificationLevel: "direct",
        identityPolicy: "identified",
        postingPolicy: "members",
        hideStaffRoles: false,
      },
    });
  });

  it("drops the audience of a private group", () => {
    expect(
      readGroupSettingsForm(settingsForm({ visibility: "private" })),
    ).toMatchObject({
      values: { visibility: "private", audienceProfileTypes: null },
    });
  });

  it("reads an official group without visibility or joining method", () => {
    expect(
      readGroupSettingsForm(
        settingsForm({
          settingsSection: "notification",
          visibility: "",
          joinMethod: "",
          audienceProfileTypes: [],
          defaultNotificationLevel: "all",
        }),
      ),
    ).toMatchObject({
      values: {
        visibility: null,
        joinMethod: null,
        audienceProfileTypes: null,
        defaultNotificationLevel: "all",
      },
    });
  });

  it("explains combinations the server would reject", () => {
    expect(
      readGroupSettingsForm(
        settingsForm({ visibility: "private", joinMethod: "open" }),
      ),
    ).toEqual({ error: "비공개 그룹은 승인 가입만 쓸 수 있습니다." });
    expect(
      readGroupSettingsForm(settingsForm({ audienceProfileTypes: [] })),
    ).toEqual({ error: "공개 대상을 하나 이상 선택해 주세요." });
    expect(readGroupSettingsForm(settingsForm({ name: "  " }))).toEqual({
      error:
        "그룹 이름은 1자 이상 50자 이하, 설명은 2,000자 이하로 입력해 주세요.",
    });
  });

  it("treats an unchecked checkbox in its own section as off", () => {
    const posting = settingsForm({ settingsSection: "posting" });
    posting.delete("postingPolicy");
    const staffRoles = settingsForm({ settingsSection: "staffRoles" });
    staffRoles.delete("hideStaffRoles");

    expect(readGroupSettingsForm(posting)).toMatchObject({
      values: { postingPolicy: "members" },
    });
    expect(readGroupSettingsForm(staffRoles)).toMatchObject({
      values: { hideStaffRoles: false },
    });
  });

  it("rejects an unknown section or missing policy", () => {
    expect(
      readGroupSettingsForm(settingsForm({ settingsSection: "join" })),
    ).toEqual({ error: "그룹 설정을 다시 확인해 주세요." });
    const missingLevel = settingsForm({});
    missingLevel.delete("defaultNotificationLevel");
    expect(readGroupSettingsForm(missingLevel)).toEqual({
      error: "그룹 설정을 다시 확인해 주세요.",
    });
  });
});

describe("official group eligibility input", () => {
  it("keeps only the list the chosen target uses", () => {
    expect(
      readOfficialEligibility({
        eligibility: "cohorts",
        profileTypes: ["student"],
        cohorts: "30 29",
      }),
    ).toEqual({
      values: { eligibility: "cohorts", profileTypes: [], cohorts: [29, 30] },
    });
    expect(
      readOfficialEligibility({
        eligibility: "everyone",
        profileTypes: ["student"],
        cohorts: "29",
      }),
    ).toEqual({
      values: { eligibility: "everyone", profileTypes: [], cohorts: [] },
    });
  });

  it("names the field and reason when the target names no one", () => {
    expect(
      readOfficialEligibility({
        eligibility: "profile_types",
        profileTypes: [],
        cohorts: "",
      }),
    ).toEqual({
      field: "eligibleProfileTypes",
      error: "사용자 유형을 하나 이상 선택해 주세요.",
    });
    expect(
      readOfficialEligibility({
        eligibility: "cohorts",
        profileTypes: [],
        cohorts: "29기",
      }),
    ).toEqual({
      field: "eligibleCohorts",
      error: "기수는 1부터 100 사이의 숫자로 입력해 주세요.",
    });
    expect(
      readOfficialEligibility({
        eligibility: "" as never,
        profileTypes: [],
        cohorts: "",
      }),
    ).toEqual({ field: "eligibility", error: "가입 대상을 선택해 주세요." });
  });
});

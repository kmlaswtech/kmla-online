import { describe, expect, it } from "vitest";

import {
  getGroupErrorMessage,
  hasMinimumGroupSearchLength,
  normalizeGroupSearchInput,
} from "~/features/groups/model/format";

describe("group invite errors", () => {
  it("explains an unavailable invite without changing other missing-resource errors", () => {
    expect(
      getGroupErrorMessage({ code: "P0002", message: "invite not found" }),
    ).toBe("사용할 수 없는 초대 링크입니다.");
    expect(
      getGroupErrorMessage({ code: "P0002", message: "group not found" }),
    ).toBe("그룹을 찾을 수 없습니다.");
  });
});

describe("group kind conversion errors", () => {
  it("asks for a rename when an official group already has the name", () => {
    expect(
      getGroupErrorMessage({
        code: "23505",
        message:
          'duplicate key value violates unique constraint "groups_official_name_unique_idx"',
      }),
    ).toBe("같은 이름의 공식 그룹이 있습니다. 그룹 이름을 먼저 바꿔 주세요.");
    expect(
      getGroupErrorMessage({
        code: "23505",
        message:
          'duplicate key value violates unique constraint "groups_slug_key"',
      }),
    ).toBe("이미 사용 중인 그룹 이름 또는 주소입니다.");
  });
});

describe("group search input", () => {
  it("accepts a one-character Korean group name", () => {
    expect(hasMinimumGroupSearchLength("한")).toBe(true);
    expect(hasMinimumGroupSearchLength("한글")).toBe(true);
  });

  it("normalizes composed Korean and surrounding whitespace", () => {
    expect(normalizeGroupSearchInput("  한글  ")).toBe("한글");
    expect(hasMinimumGroupSearchLength("  한  ")).toBe(true);
  });
});

describe("group role errors", () => {
  it("explains that an app admin's official group role is fixed", () => {
    expect(
      getGroupErrorMessage({
        code: "42501",
        message: "app administrators keep their official group role",
      }),
    ).toBe("앱 관리자의 공식 그룹 역할은 바꿀 수 없습니다.");
    expect(getGroupErrorMessage({ code: "42501", message: "other" })).toBe(
      "이 작업을 수행할 권한이 없습니다.",
    );
  });
});

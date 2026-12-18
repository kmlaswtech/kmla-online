import { describe, expect, it } from "vitest";

import {
  getAdminErrorMessage,
  isAdminAccessError,
  isRecentAdminAuthError,
} from "~/features/admin/model/types";

describe("admin model", () => {
  it("separates reauthentication from ordinary authorization failures", () => {
    const recent = {
      code: "42501",
      message: "recent password authentication required",
    };
    const forbidden = { code: "42501", message: "app administrator required" };

    expect(isRecentAdminAuthError(recent)).toBe(true);
    expect(isAdminAccessError(recent)).toBe(false);
    expect(isAdminAccessError(forbidden)).toBe(true);
  });

  // 졸업 전환을 바로잡는 유형 수정(§16.12)의 실패를 관리자가 고칠 수 있는 말로 바꾼다.
  it("explains why a profile type change failed", () => {
    expect(
      getAdminErrorMessage({
        code: "22023",
        message: "student number required",
      }),
    ).toBe("재학생은 학번을 입력해야 합니다.");
    expect(
      getAdminErrorMessage({
        code: "23514",
        message:
          'new row for relation "profiles" violates check constraint "profiles_student_number_format"',
      }),
    ).toBe("학번은 숫자 6자리여야 합니다.");
    expect(
      getAdminErrorMessage({
        code: "23505",
        message:
          'duplicate key value violates unique constraint "profiles_student_number_key"',
      }),
    ).toBe("다른 사용자가 이미 쓰는 학번입니다.");
    expect(
      getAdminErrorMessage({
        code: "22023",
        message: "profile type unchanged",
      }),
    ).toBe("이미 바뀐 사용자입니다. 목록을 새로고침해 주세요.");
  });

  // 학적 정보 수정(§16.13)이 거부되면 관리자가 다음에 할 일을 알려 준다.
  it("explains why a school record correction failed", () => {
    expect(
      getAdminErrorMessage({
        code: "22023",
        message: "cohort already graduated",
      }),
    ).toBe("졸업한 기수입니다. 먼저 졸업생으로 전환해 주세요.");
    expect(
      getAdminErrorMessage({
        code: "23514",
        message:
          'new row for relation "profiles" violates check constraint "profiles_cohort_range"',
      }),
    ).toBe("기수는 1~100으로 입력해 주세요.");
    expect(
      getAdminErrorMessage({
        code: "22023",
        message: "student or alumni profile required",
      }),
    ).toBe("재학생·졸업생만 고칠 수 있습니다. 목록을 새로고침해 주세요.");
  });

  it("tells the admin when another admin already handled the application", () => {
    expect(
      getAdminErrorMessage({
        code: "55000",
        message: "pending application not found",
      }),
    ).toBe("이미 처리된 신청입니다. 목록을 새로고침해 주세요.");
  });

  it("gives the final-admin invariant a useful message", () => {
    expect(
      getAdminErrorMessage({
        code: "55000",
        message: "the final app administrator cannot be demoted",
      }),
    ).toBe("마지막 앱 관리자는 강등할 수 없습니다.");
  });

  it("학교 공지 동기화 설정과 계정 입력 오류를 안내한다", () => {
    expect(
      getAdminErrorMessage({
        code: "55000",
        message: "school notice sync vault configuration is missing",
      }),
    ).toBe("동기화 설정(Vault)이 없어 실행하지 못했습니다.");
    expect(
      getAdminErrorMessage({
        code: "22023",
        message: "school id must be 1 to 100 characters",
      }),
    ).toBe("학교 아이디를 입력해 주세요.");
    expect(
      getAdminErrorMessage({
        code: "22023",
        message: "school password must be 1 to 200 characters",
      }),
    ).toBe("학교 비밀번호를 입력해 주세요.");
  });
});

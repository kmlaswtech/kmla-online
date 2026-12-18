import { describe, expect, it } from "vitest";
import userEvent from "@testing-library/user-event";

import { AppAdminsScreen } from "~/features/admin/components/app-admins-screen";
import { GongangManagersScreen } from "~/features/admin/components/gongang-managers-screen";
import type {
  AcceptedUser,
  AdminMember,
  RosterMember,
} from "~/features/admin/model/types";
import { renderRoute, screen, within } from "../../../router";

function candidate(overrides: Partial<RosterMember>): RosterMember {
  return {
    profile_id: 1,
    pub_id: "member",
    name: "이름",
    profile_type: "student",
    cohort: 30,
    department: null,
    is_app_admin: false,
    approved_at: "2026-03-01T00:00:00+00:00",
    is_suspended: false,
    suspension_expires_at: null,
    is_returning_student: false,
    ...overrides,
  };
}

// 김현역(30기), 박복학(30.5기 복학생), 이관리(앱 관리자이자 공강 관리자, 29.5기 복학생).
const candidates = [
  candidate({ profile_id: 1, pub_id: "kim", name: "김현역" }),
  candidate({
    profile_id: 2,
    pub_id: "park",
    name: "박복학",
    is_returning_student: true,
  }),
  candidate({
    profile_id: 3,
    pub_id: "lee",
    name: "이관리",
    cohort: 29,
    is_returning_student: true,
    is_app_admin: true,
  }),
];

const manager: AcceptedUser = {
  profile_id: 3,
  pub_id: "lee",
  name: "이관리",
  profile_type: "student",
  cohort: 29,
  department: "학생회",
  has_gongang_manage: true,
  total_count: 1,
  is_returning_student: true,
};

const admin: AdminMember = {
  profile_id: 3,
  pub_id: "lee",
  name: "이관리",
  profile_type: "student",
  cohort: 29,
  department: "학생회",
  is_app_admin: true,
  is_self: false,
  total_count: 1,
  is_returning_student: true,
};

function rowOf(list: HTMLElement, name: string): HTMLElement {
  const row = within(list)
    .getAllByRole("listitem")
    .find((item) => within(item).queryByRole("link", { name }));
  if (!row) throw new Error(`no row for ${name}`);
  return row;
}

describe("candidate pickers", () => {
  it("lists every candidate before searching, with n.5 cohorts", () => {
    renderRoute(() => (
      <GongangManagersScreen managers={[manager]} candidates={candidates} />
    ));
    const list = screen.getByRole("list", { name: "공강 관리자 후보" });

    expect(within(list).getByText("김현역")).toBeVisible();
    expect(within(list).getByText(/@park · 재학생 · 30\.5기/)).toBeVisible();
  });

  it("shows returning students in the current manager list as n.5", () => {
    renderRoute(() => (
      <GongangManagersScreen managers={[manager]} candidates={[]} />
    ));

    expect(screen.getByText(/@lee · 재학생 · 29\.5기/)).toBeVisible();
  });

  it("marks candidates who already manage gongang", () => {
    renderRoute(() => (
      <GongangManagersScreen managers={[manager]} candidates={candidates} />
    ));
    const list = screen.getByRole("list", { name: "공강 관리자 후보" });
    const row = rowOf(list, "이관리");

    expect(within(row).getByText("공강 관리자")).toBeVisible();
    expect(
      within(row).getByRole("button", { name: "권한 부여" }),
    ).toBeDisabled();
  });

  it("filters candidates by search and cohort without a status or sort dropdown", async () => {
    const user = userEvent.setup();
    renderRoute(() => (
      <GongangManagersScreen managers={[]} candidates={candidates} />
    ));
    const list = () => screen.getByRole("list", { name: "공강 관리자 후보" });

    expect(screen.getByRole("combobox", { name: "기수" })).toBeVisible();
    expect(
      screen.queryByRole("combobox", { name: "상태" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("combobox", { name: "정렬" }),
    ).not.toBeInTheDocument();

    await user.type(screen.getByRole("searchbox"), "복학");
    expect(within(list()).queryByText("김현역")).not.toBeInTheDocument();
    expect(within(list()).getByText("박복학")).toBeVisible();
  });

  it("marks the signed-in admin's own candidate row", () => {
    renderRoute(() => (
      <AppAdminsScreen
        roster={[{ ...admin, is_self: true }]}
        candidates={candidates}
      />
    ));
    const list = screen.getByRole("list", { name: "앱 관리자 후보" });

    expect(within(rowOf(list, "이관리")).getByText("나")).toBeVisible();
    expect(
      within(rowOf(list, "김현역")).queryByText("나"),
    ).not.toBeInTheDocument();
  });

  it("marks candidates who are already app admins", () => {
    renderRoute(() => (
      <AppAdminsScreen roster={[admin]} candidates={candidates} />
    ));
    const list = screen.getByRole("list", { name: "앱 관리자 후보" });
    const row = rowOf(list, "이관리");

    expect(within(row).getByText("앱 관리자")).toBeVisible();
    expect(
      within(row).getByRole("button", { name: "관리자 임명" }),
    ).toBeDisabled();
    expect(within(list).getByText("김현역")).toBeVisible();
    expect(screen.getAllByText(/@lee · 재학생 · 29\.5기/)[0]).toBeVisible();
  });
});

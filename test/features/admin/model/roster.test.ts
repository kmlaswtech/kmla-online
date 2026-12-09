import { describe, expect, it } from "vitest";

import {
  filterRoster,
  rosterCsv,
  rosterGroups,
  rosterStatusCounts,
  rosterTypeCounts,
  type RosterFilter,
} from "~/features/admin/model/roster";
import type { RosterMember } from "~/features/admin/model/types";

function member(overrides: Partial<RosterMember>): RosterMember {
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

const members = [
  member({
    profile_id: 1,
    pub_id: "kim30",
    name: "김학생",
    cohort: 30,
    department: "학생회",
  }),
  member({
    profile_id: 2,
    pub_id: "lee29",
    name: "이학생",
    cohort: 29,
    approved_at: "2026-05-01T00:00:00+00:00",
  }),
  member({
    profile_id: 3,
    pub_id: "park20",
    name: "박졸업",
    profile_type: "alumni",
    cohort: 20,
  }),
  member({
    profile_id: 4,
    pub_id: "choi-t",
    name: "최선생",
    profile_type: "teacher",
    cohort: null,
    is_app_admin: true,
  }),
  member({
    profile_id: 5,
    pub_id: "jung-t",
    name: "정선생",
    profile_type: "teacher",
    cohort: null,
  }),
];

const all: RosterFilter = {
  type: "all",
  group: null,
  query: "",
  sort: "name",
  status: "all",
};

describe("roster", () => {
  it("counts members by type", () => {
    expect(rosterTypeCounts(members)).toEqual({
      all: 5,
      student: 2,
      alumni: 1,
      teacher: 2,
    });
  });

  it("groups students and alumni by newest cohort", () => {
    expect(
      rosterGroups(members, "all", "all").map((group) => group.label),
    ).toEqual(["30기", "29기", "20기"]);
    expect(rosterGroups(members, "student", "all")).toEqual([
      { key: "30", label: "30기", count: 1 },
      { key: "29", label: "29기", count: 1 },
    ]);
    expect(rosterGroups(members, "teacher", "all")).toEqual([]);
  });

  it("filters by type, group and search text", () => {
    const names = (filter: Partial<RosterFilter>) =>
      filterRoster(members, { ...all, ...filter }).map((row) => row.name);

    expect(names({ type: "student", group: "29" })).toEqual(["이학생"]);
    expect(names({ query: "학생회" })).toEqual(["김학생"]);
    expect(
      filterRoster(
        [
          ...members,
          member({ profile_id: 9, name: "정지중", is_suspended: true }),
        ],
        { ...all, status: "suspended" },
      ).map((row) => row.name),
    ).toEqual(["정지중"]);
    expect(names({ query: "PARK" })).toEqual(["박졸업"]);
  });

  it("sorts by name, newest cohort or latest approval", () => {
    const names = (sort: RosterFilter["sort"]) =>
      filterRoster(members, { ...all, sort }).map((row) => row.name);

    expect(names("name")).toEqual([
      "김학생",
      "박졸업",
      "이학생",
      "정선생",
      "최선생",
    ]);
    expect(names("cohort").slice(0, 3)).toEqual(["김학생", "이학생", "박졸업"]);
    expect(names("approved")[0]).toBe("이학생");
  });

  it("writes an Excel-safe CSV", () => {
    const csv = rosterCsv([
      member({ name: '=HYPERLINK("x")', department: "a,b" }),
    ]);
    const [header, row] = csv.slice(1).trimEnd().split("\r\n");

    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(header).toBe(
      "이름,공개 ID,유형,기수,복학생,부서,앱 관리자,승인 시각",
    );
    expect(row).toBe(
      `"'=HYPERLINK(""x"")",member,재학생,30,,"a,b",,2026-03-01T00:00:00+00:00`,
    );
  });

  describe("returning students", () => {
    // 30기 현역 김학생과 30.5기 복학생 한복학(재학), 29.5기 졸업한 복학생 오복학.
    const withReturning = [
      ...members,
      member({
        profile_id: 6,
        pub_id: "han30r",
        name: "한복학",
        cohort: 30,
        is_returning_student: true,
      }),
      member({
        profile_id: 7,
        pub_id: "oh29r",
        name: "오복학",
        profile_type: "alumni",
        cohort: 29,
        is_returning_student: true,
        is_suspended: true,
      }),
    ];

    it("gives returning students their own n.5 cohort group", () => {
      expect(rosterGroups(withReturning, "all", "all")).toEqual([
        { key: "30.5", label: "30.5기", count: 1 },
        { key: "30", label: "30기", count: 1 },
        { key: "29.5", label: "29.5기", count: 1 },
        { key: "29", label: "29기", count: 1 },
        { key: "20", label: "20기", count: 1 },
      ]);
    });

    it("keeps the n.5 group apart from the cohort they entered with", () => {
      const names = (group: string) =>
        filterRoster(withReturning, { ...all, group }).map((row) => row.name);

      expect(names("30")).toEqual(["김학생"]);
      expect(names("30.5")).toEqual(["한복학"]);
    });

    it("lists only returning students under the returning status", () => {
      expect(
        filterRoster(withReturning, { ...all, status: "returning" }).map(
          (row) => row.name,
        ),
      ).toEqual(["오복학", "한복학"]);
    });

    it("offers only the cohort groups left by the chosen type and status", () => {
      expect(
        rosterGroups(withReturning, "all", "returning").map((g) => g.label),
      ).toEqual(["30.5기", "29.5기"]);
      expect(
        rosterGroups(withReturning, "student", "returning").map((g) => g.label),
      ).toEqual(["30.5기"]);
      expect(
        rosterGroups(withReturning, "all", "suspended").map((g) => g.label),
      ).toEqual(["29.5기"]);
    });

    it("counts each status within the chosen type", () => {
      expect(rosterStatusCounts(withReturning, "all")).toEqual({
        all: 7,
        suspended: 1,
        returning: 2,
      });
      expect(rosterStatusCounts(withReturning, "student")).toEqual({
        all: 3,
        suspended: 0,
        returning: 1,
      });
    });

    it("sorts an n.5 cohort between the cohort after it and its own", () => {
      expect(
        filterRoster(withReturning, { ...all, sort: "cohort" })
          .slice(0, 5)
          .map((row) => row.name),
      ).toEqual(["한복학", "김학생", "오복학", "이학생", "박졸업"]);
    });

    it("writes the n.5 cohort and the returning flag to the CSV", () => {
      const [, row] = rosterCsv([
        member({ cohort: 30, is_returning_student: true }),
      ])
        .slice(1)
        .trimEnd()
        .split("\r\n");

      expect(row).toBe(
        `이름,member,재학생,30.5,예,,,2026-03-01T00:00:00+00:00`,
      );
    });
  });
});

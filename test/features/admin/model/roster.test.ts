import { describe, expect, it } from "vitest";

import {
  filterRoster,
  rosterCsv,
  rosterGroups,
  rosterStatusCounts,
  rosterTypeCounts,
  settleRosterSelection,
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

/** 목록을 연 뒤의 시각. 정지 해제 예정 시각을 이 앞뒤로 둔다. */
const NOW = Date.parse("2026-06-01T00:00:00+00:00");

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
      rosterGroups(members, "all", "all", NOW).map((group) => group.label),
    ).toEqual(["30기", "29기", "20기"]);
    expect(rosterGroups(members, "student", "all", NOW)).toEqual([
      { key: "30", label: "30기", count: 1 },
      { key: "29", label: "29기", count: 1 },
    ]);
    expect(rosterGroups(members, "teacher", "all", NOW)).toEqual([]);
  });

  it("filters by type, group and search text", () => {
    const names = (filter: Partial<RosterFilter>) =>
      filterRoster(members, { ...all, ...filter }, NOW).map((row) => row.name);

    expect(names({ type: "student", group: "29" })).toEqual(["이학생"]);
    expect(names({ query: "학생회" })).toEqual(["김학생"]);
    expect(
      filterRoster(
        [
          ...members,
          member({ profile_id: 9, name: "정지중", is_suspended: true }),
        ],
        { ...all, status: "suspended" },
        NOW,
      ).map((row) => row.name),
    ).toEqual(["정지중"]);
    expect(names({ query: "PARK" })).toEqual(["박졸업"]);
  });

  it("sorts by name, newest cohort or latest approval", () => {
    const names = (sort: RosterFilter["sort"]) =>
      filterRoster(members, { ...all, sort }, NOW).map((row) => row.name);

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

  describe("suspension status", () => {
    // 목록을 불러올 때는 둘 다 정지 중이었지만, 한 명은 화면을 연 사이 해제 시각이 지났다.
    const suspended = [
      member({
        profile_id: 11,
        name: "만료됨",
        is_suspended: true,
        suspension_expires_at: "2026-05-31T23:50:00+00:00",
      }),
      member({
        profile_id: 12,
        name: "정지중",
        is_suspended: true,
        suspension_expires_at: "2026-06-01T00:10:00+00:00",
      }),
      member({ profile_id: 13, name: "무기한", is_suspended: true }),
    ];

    it("counts only suspensions that have not ended yet", () => {
      expect(rosterStatusCounts(suspended, "all", NOW).suspended).toBe(2);
    });

    it("lists only suspensions that have not ended yet", () => {
      expect(
        filterRoster(suspended, { ...all, status: "suspended" }, NOW).map(
          (row) => row.name,
        ),
      ).toEqual(["무기한", "정지중"]);
    });
  });

  describe("settling the selection", () => {
    const roster = [
      member({ profile_id: 21, name: "현역", cohort: 30 }),
      member({
        profile_id: 22,
        name: "복학",
        cohort: 29,
        is_returning_student: true,
      }),
      member({
        profile_id: 23,
        name: "정지",
        cohort: 30,
        is_suspended: true,
      }),
      member({
        profile_id: 24,
        name: "교사",
        profile_type: "teacher",
        cohort: null,
      }),
    ];

    it("keeps a cohort and status that are still offered", () => {
      expect(
        settleRosterSelection(
          roster,
          { type: "student", status: "suspended", group: "30" },
          NOW,
        ),
      ).toEqual({ status: "suspended", group: "30" });
    });

    it("clears a cohort the chosen status no longer offers", () => {
      expect(
        settleRosterSelection(
          roster,
          { type: "all", status: "returning", group: "30" },
          NOW,
        ),
      ).toEqual({ status: "returning", group: null });
    });

    it("clears a status with nobody in the chosen type", () => {
      expect(
        settleRosterSelection(
          roster,
          { type: "teacher", status: "suspended", group: null },
          NOW,
        ),
      ).toEqual({ status: "all", group: null });
    });

    it("clears a suspended status once its last suspension has ended", () => {
      expect(
        settleRosterSelection(
          roster,
          { type: "all", status: "suspended", group: null },
          Date.parse("2026-06-01T00:00:00+00:00"),
        ),
      ).toEqual({ status: "suspended", group: null });
      expect(
        settleRosterSelection(
          roster.map((row) =>
            row.is_suspended
              ? { ...row, suspension_expires_at: "2026-05-31T00:00:00+00:00" }
              : row,
          ),
          { type: "all", status: "suspended", group: null },
          NOW,
        ),
      ).toEqual({ status: "all", group: null });
    });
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
      expect(rosterGroups(withReturning, "all", "all", NOW)).toEqual([
        { key: "30.5", label: "30.5기", count: 1 },
        { key: "30", label: "30기", count: 1 },
        { key: "29.5", label: "29.5기", count: 1 },
        { key: "29", label: "29기", count: 1 },
        { key: "20", label: "20기", count: 1 },
      ]);
    });

    it("keeps the n.5 group apart from the cohort they entered with", () => {
      const names = (group: string) =>
        filterRoster(withReturning, { ...all, group }, NOW).map(
          (row) => row.name,
        );

      expect(names("30")).toEqual(["김학생"]);
      expect(names("30.5")).toEqual(["한복학"]);
    });

    it("lists only returning students under the returning status", () => {
      expect(
        filterRoster(withReturning, { ...all, status: "returning" }, NOW).map(
          (row) => row.name,
        ),
      ).toEqual(["오복학", "한복학"]);
    });

    it("offers only the cohort groups left by the chosen type and status", () => {
      expect(
        rosterGroups(withReturning, "all", "returning", NOW).map(
          (g) => g.label,
        ),
      ).toEqual(["30.5기", "29.5기"]);
      expect(
        rosterGroups(withReturning, "student", "returning", NOW).map(
          (g) => g.label,
        ),
      ).toEqual(["30.5기"]);
      expect(
        rosterGroups(withReturning, "all", "suspended", NOW).map(
          (g) => g.label,
        ),
      ).toEqual(["29.5기"]);
    });

    it("counts each status within the chosen type", () => {
      expect(rosterStatusCounts(withReturning, "all", NOW)).toEqual({
        all: 7,
        suspended: 1,
        returning: 2,
      });
      expect(rosterStatusCounts(withReturning, "student", NOW)).toEqual({
        all: 3,
        suspended: 0,
        returning: 1,
      });
    });

    it("sorts an n.5 cohort between the cohort after it and its own", () => {
      expect(
        filterRoster(withReturning, { ...all, sort: "cohort" }, NOW)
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

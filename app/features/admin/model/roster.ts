import { formatProfileType } from "~/features/admin/model/format";
import type { RosterMember } from "~/features/admin/model/types";

export type RosterType = "all" | RosterMember["profile_type"];
export type RosterSort = "name" | "cohort" | "approved";
/** 정지 중과 복학생은 한 드롭다운에서 하나만 고른다. */
export type RosterStatus = "all" | "suspended" | "returning";

export interface RosterFilter {
  type: RosterType;
  /** 기수 그룹 키(`30`, 복학생은 `30.5`). `null`이면 전체. */
  group: string | null;
  query: string;
  sort: RosterSort;
  status: RosterStatus;
}

export interface RosterGroup {
  key: string;
  label: string;
  count: number;
}

export const ROSTER_TYPES: RosterType[] = [
  "all",
  "student",
  "alumni",
  "teacher",
];

const collator = new Intl.Collator("ko");

export const ROSTER_STATUSES: RosterStatus[] = [
  "all",
  "suspended",
  "returning",
];

/** 프로필 표기(`n.5기`)대로 복학생은 원래 기수 뒤의 반 기수다. 기수가 없는 교직원은 `null`. */
function effectiveCohort(member: RosterMember): number | null {
  if (member.cohort === null) return null;
  return member.cohort + (member.is_returning_student ? 0.5 : 0);
}

/** 복학생은 원래 기수(`30`)와 섞이지 않게 `30.5` 그룹에 따로 묶는다. */
function groupKey(member: RosterMember): string | null {
  const cohort = effectiveCohort(member);
  return cohort === null ? null : String(cohort);
}

function matchesType(member: RosterMember, type: RosterType): boolean {
  return type === "all" || member.profile_type === type;
}

/** 목록을 연 뒤 해제 시각이 지났으면 더는 정지 중이 아니다. 행 표시와 상태 필터가 같은 판정을 쓴다. */
export function isSuspendedNow(member: RosterMember, now: number): boolean {
  return (
    member.is_suspended &&
    (member.suspension_expires_at === null ||
      Date.parse(member.suspension_expires_at) > now)
  );
}

function matchesStatus(
  member: RosterMember,
  status: RosterStatus,
  now: number,
): boolean {
  if (status === "suspended") return isSuspendedNow(member, now);
  if (status === "returning") return member.is_returning_student;
  return true;
}

export function rosterTypeCounts(
  members: RosterMember[],
): Record<RosterType, number> {
  const counts: Record<RosterType, number> = {
    all: members.length,
    student: 0,
    alumni: 0,
    teacher: 0,
  };
  for (const member of members) counts[member.profile_type] += 1;
  return counts;
}

/** 지금 고른 유형 안의 상태별 인원. */
export function rosterStatusCounts(
  members: RosterMember[],
  type: RosterType,
  now: number,
): Record<RosterStatus, number> {
  const counts: Record<RosterStatus, number> = {
    all: 0,
    suspended: 0,
    returning: 0,
  };
  for (const member of members) {
    if (!matchesType(member, type)) continue;
    for (const status of ROSTER_STATUSES)
      if (matchesStatus(member, status, now)) counts[status] += 1;
  }
  return counts;
}

/** 지금 고른 유형과 상태 안의 기수별 인원. 최신 기수부터. 둘 다 고른 채 빈 기수를 고를 수 없게 그 안에서만 센다. */
export function rosterGroups(
  members: RosterMember[],
  type: RosterType,
  status: RosterStatus,
  now: number,
): RosterGroup[] {
  const counts = new Map<string, number>();
  for (const member of members) {
    if (!matchesType(member, type) || !matchesStatus(member, status, now))
      continue;
    const key = groupKey(member);
    if (key === null) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Array.from(counts, ([key, count]) => ({
    key,
    label: `${key}기`,
    count,
  })).sort((a, b) => Number(b.key) - Number(a.key));
}

export function filterRoster(
  members: RosterMember[],
  { type, group, query, sort, status }: RosterFilter,
  now: number,
): RosterMember[] {
  const needle = query.trim().toLowerCase();
  const filtered = members.filter(
    (member) =>
      matchesStatus(member, status, now) &&
      matchesType(member, type) &&
      (group === null || groupKey(member) === group) &&
      (!needle ||
        member.name.toLowerCase().includes(needle) ||
        member.pub_id.toLowerCase().includes(needle) ||
        (member.department?.toLowerCase().includes(needle) ?? false)),
  );
  const byName = (a: RosterMember, b: RosterMember) =>
    collator.compare(a.name, b.name) || a.profile_id - b.profile_id;
  return filtered.sort((a, b) => {
    if (sort === "cohort")
      // 최신 기수 먼저, 기수 없는 교직원은 뒤로.
      return (
        (effectiveCohort(b) ?? -1) - (effectiveCohort(a) ?? -1) || byName(a, b)
      );
    if (sort === "approved")
      return b.approved_at.localeCompare(a.approved_at) || byName(a, b);
    return byName(a, b);
  });
}

export interface RosterSelection {
  status: RosterStatus;
  group: string | null;
}

/**
 * 지금 항목에 남은 상태와 기수만 남긴다. 유형을 바꿔 그 유형에 해당 상태가 없거나, 마지막 정지가
 * 끝났거나, 상태를 바꿔 고른 기수가 빠지면 전체로 돌린다. 화면은 이 결과로 선택 자체를 바꿔,
 * 숨은 선택이 나중에 항목이 돌아올 때 되살아나지 않게 한다.
 */
export function settleRosterSelection(
  members: RosterMember[],
  { type, status, group }: RosterSelection & { type: RosterType },
  now: number,
): RosterSelection {
  const settledStatus =
    status === "all" || rosterStatusCounts(members, type, now)[status]
      ? status
      : "all";
  const settledGroup =
    group !== null &&
    rosterGroups(members, type, settledStatus, now).some(
      (item) => item.key === group,
    )
      ? group
      : null;
  return { status: settledStatus, group: settledGroup };
}

const BOM = String.fromCharCode(0xfeff);

const CSV_HEADER = [
  "이름",
  "공개 ID",
  "유형",
  "기수",
  "복학생",
  "부서",
  "앱 관리자",
  "승인 시각",
];

/**
 * 엑셀에서 바로 여는 CSV. 한글이 깨지지 않게 BOM을 앞에 붙인다.
 * `=`·`+`·`-`·`@`로 시작하는 칸은 엑셀이 수식으로 실행하므로 앞에 `'`를 붙여 글자로 둔다.
 */
export function rosterCsv(members: RosterMember[]): string {
  const rows = members.map((member) => [
    member.name,
    member.pub_id,
    formatProfileType(member.profile_type),
    groupKey(member) ?? "",
    member.is_returning_student ? "예" : "",
    member.department ?? "",
    member.is_app_admin ? "예" : "",
    member.approved_at,
  ]);
  return `${BOM}${[CSV_HEADER, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

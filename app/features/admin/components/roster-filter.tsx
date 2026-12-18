import { useMemo, useState } from "react";

import { formatProfileType } from "~/features/admin/model/format";
import {
  filterRoster,
  ROSTER_STATUSES,
  ROSTER_TYPES,
  rosterGroups,
  rosterStatusCounts,
  rosterTypeCounts,
  settleRosterSelection,
  type RosterGroup,
  type RosterSort,
  type RosterStatus,
  type RosterType,
} from "~/features/admin/model/roster";
import type { RosterMember } from "~/features/admin/model/types";
import { useClientNow } from "~/shared/hooks/use-client-now";
import { Button } from "~/shared/ui/button";
import { Input } from "~/shared/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/shared/ui/select";

/**
 * `roster`는 전체 인원 화면의 유형·기수·상태·정렬. `picker`는 권한을 줄 한 사람을 찾는 후보 목록이라
 * 권한과 관계없는 상태와 정렬을 빼고 이름순으로 둔다.
 */
export type RosterFilterVariant = "roster" | "picker";

/** 한 번에 그리는 줄 수. 졸업생이 쌓이면 수천 명이 되므로 나머지는 `더 보기`로 잇는다. */
const PAGE_SIZE = 200;

/** 좁은 화면은 2열로 채우고, 넓은 화면은 한 줄에 내용 폭으로 둔다. */
const TRIGGER = "w-full sm:w-auto sm:min-w-32";

const SORT_LABELS: Record<RosterSort, string> = {
  name: "이름순",
  cohort: "최신 기수순",
  approved: "최근 승인순",
};

/** 드롭다운이 나란히 있어 `전체`만으로는 무엇의 전체인지 모른다. 트리거에 그대로 보이는 이름이다. */
const TYPE_LABELS: Record<RosterType, string> = {
  all: "모든 유형",
  student: formatProfileType("student"),
  alumni: formatProfileType("alumni"),
  teacher: formatProfileType("teacher"),
};

const STATUS_LABELS: Record<RosterStatus, string> = {
  all: "모든 상태",
  suspended: "정지 중",
  returning: "복학생",
};

/** `Select` 값은 `null`을 쓸 수 없어 기수 전체를 이 키로 둔다. 기수 키는 숫자라 겹치지 않는다. */
const ALL_GROUPS = "all";

export interface RosterFilterState {
  variant: RosterFilterVariant;
  now: number;
  type: RosterType;
  group: string | null;
  status: RosterStatus;
  sort: RosterSort;
  query: string;
  typeCounts: Record<RosterType, number>;
  statusCounts: Record<RosterStatus, number>;
  groups: RosterGroup[];
  /** 조건에 맞는 전체. CSV처럼 화면에 그린 줄 수와 관계없이 쓸 때. */
  visible: RosterMember[];
  /** 지금 그리는 줄. 나머지는 `RosterMoreButton`으로 잇는다. */
  shown: RosterMember[];
  setType: (type: RosterType) => void;
  setGroup: (group: string | null) => void;
  setStatus: (status: RosterStatus) => void;
  setSort: (sort: RosterSort) => void;
  setQuery: (query: string) => void;
  showMore: () => void;
}

export function useRosterFilter(
  members: RosterMember[],
  variant: RosterFilterVariant = "roster",
): RosterFilterState {
  const [type, setTypeState] = useState<RosterType>("all");
  const [group, setGroupState] = useState<string | null>(null);
  const [status, setStatusState] = useState<RosterStatus>("all");
  const [sort, setSort] = useState<RosterSort>("name");
  const [query, setQueryState] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const now = useClientNow();

  const typeCounts = useMemo(() => rosterTypeCounts(members), [members]);
  // 유형·상태를 바꾸거나 마지막 정지가 끝나 고른 상태나 기수가 항목에서 빠지면 전체로 돌린다.
  // 표시만 바꾸면 숨은 선택이 항목이 돌아올 때 되살아나므로 상태 자체를 렌더 중에 고친다.
  const settled = useMemo(
    () => settleRosterSelection(members, { type, status, group }, now),
    [members, type, status, group, now],
  );
  if (settled.status !== status) setStatusState(settled.status);
  if (settled.group !== group) setGroupState(settled.group);
  const statusCounts = useMemo(
    () => rosterStatusCounts(members, type, now),
    [members, type, now],
  );
  const groups = useMemo(
    () => rosterGroups(members, type, settled.status, now),
    [members, type, settled.status, now],
  );
  const visible = useMemo(
    () =>
      filterRoster(
        members,
        {
          type,
          group: settled.group,
          query,
          sort,
          status: settled.status,
        },
        now,
      ),
    [members, type, settled.group, query, sort, settled.status, now],
  );

  const resetPage = () => setLimit(PAGE_SIZE);
  return {
    variant,
    now,
    type,
    group: settled.group,
    status: settled.status,
    sort,
    query,
    typeCounts,
    statusCounts,
    groups,
    visible,
    shown: visible.slice(0, limit),
    setType: (next) => {
      setTypeState(next);
      setGroupState(null);
      resetPage();
    },
    setGroup: (next) => {
      setGroupState(next);
      resetPage();
    },
    setStatus: (next) => {
      setStatusState(next);
      resetPage();
    },
    setSort,
    setQuery: (next) => {
      setQueryState(next);
      resetPage();
    },
    showMore: () => setLimit((current) => current + PAGE_SIZE),
  };
}

function OptionCount({ count }: { count: number }) {
  return (
    <span className="ml-auto text-muted-foreground tabular-nums">{count}</span>
  );
}

/** 검색창과 드롭다운, 걸러진 인원 수. 후보 목록(`picker`)은 유형·기수만 고른다. */
export function RosterFilterBar({
  filter,
  searchLabel,
}: {
  filter: RosterFilterState;
  searchLabel: string;
}) {
  const roster = filter.variant === "roster";
  return (
    <>
      <Input
        type="search"
        value={filter.query}
        onChange={(event) => filter.setQuery(event.target.value)}
        placeholder="이름, 공개 ID 또는 부서"
        aria-label={searchLabel}
        className="[&::-webkit-search-cancel-button]:appearance-none"
      />

      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
        <Select
          value={filter.type}
          items={TYPE_LABELS}
          onValueChange={(value) => {
            if (value) filter.setType(value);
          }}
        >
          <SelectTrigger aria-label="사용자 유형" className={TRIGGER}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false} align="start">
            {ROSTER_TYPES.map((value) => (
              <SelectItem key={value} value={value}>
                {TYPE_LABELS[value]}
                <OptionCount count={filter.typeCounts[value]} />
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={filter.group ?? ALL_GROUPS}
          items={{
            [ALL_GROUPS]: "모든 기수",
            ...Object.fromEntries(
              filter.groups.map((item) => [item.key, item.label]),
            ),
          }}
          // 기수가 하나뿐이어도 열어 두어야 조작 직후 잠겨 고장처럼 보이지 않는다. 고를 기수가 없을 때만 잠근다.
          disabled={!filter.groups.length}
          onValueChange={(value) =>
            filter.setGroup(!value || value === ALL_GROUPS ? null : value)
          }
        >
          <SelectTrigger aria-label="기수" className={TRIGGER}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false} align="start">
            <SelectItem value={ALL_GROUPS}>모든 기수</SelectItem>
            {filter.groups.map((item) => (
              <SelectItem key={item.key} value={item.key}>
                {item.label}
                <OptionCount count={item.count} />
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {roster ? (
          <Select
            value={filter.status}
            items={STATUS_LABELS}
            onValueChange={(value) => {
              if (value) filter.setStatus(value);
            }}
          >
            <SelectTrigger aria-label="상태" className={TRIGGER}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false} align="start">
              {ROSTER_STATUSES.map((value) => (
                <SelectItem
                  key={value}
                  value={value}
                  disabled={value !== "all" && !filter.statusCounts[value]}
                >
                  {STATUS_LABELS[value]}
                  <OptionCount count={filter.statusCounts[value]} />
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}

        {roster ? (
          <Select
            value={filter.sort}
            items={SORT_LABELS}
            onValueChange={(value) => {
              if (value) filter.setSort(value);
            }}
          >
            <SelectTrigger aria-label="정렬" className={TRIGGER}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false} align="start">
              {(Object.keys(SORT_LABELS) as RosterSort[]).map((value) => (
                <SelectItem key={value} value={value}>
                  {SORT_LABELS[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
      </div>

      <p className="text-sm text-muted-foreground" aria-live="polite">
        {filter.visible.length}명
      </p>
    </>
  );
}

export function RosterMoreButton({ filter }: { filter: RosterFilterState }) {
  const remaining = filter.visible.length - filter.shown.length;
  if (remaining <= 0) return null;
  return (
    <div className="flex justify-center px-4 pt-4">
      <Button variant="outline" onClick={filter.showMore}>
        더 보기 ({remaining}명 남음)
      </Button>
    </div>
  );
}

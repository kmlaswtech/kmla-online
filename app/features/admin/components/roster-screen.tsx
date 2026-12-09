import { DownloadIcon, MoreHorizontalIcon } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import { AdminPersonRow } from "~/features/admin/components/member-list";
import { ProfileTypeDialog } from "~/features/admin/components/profile-type-dialog";
import { SuspensionDialog } from "~/features/admin/components/suspension-dialog";
import { formatProfileType } from "~/features/admin/model/format";
import {
  filterRoster,
  isSuspendedNow,
  ROSTER_STATUSES,
  ROSTER_TYPES,
  rosterCsv,
  rosterGroups,
  rosterStatusCounts,
  rosterTypeCounts,
  settleRosterSelection,
  type RosterSort,
  type RosterStatus,
  type RosterType,
} from "~/features/admin/model/roster";
import type { RosterMember } from "~/features/admin/model/types";
// 배럴(`~/features/auth`)은 인증 화면 컴포넌트까지 끌고 온다. 표시 함수만 필요하다.
import { describeSuspensionEnd } from "~/features/auth/model/suspension";
import { useClientNow } from "~/shared/hooks/use-client-now";
import { getKoreaDateIso } from "~/shared/lib/korea-date";
import { Badge } from "~/shared/ui/badge";
import { Button } from "~/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/shared/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "~/shared/ui/dropdown-menu";
import { Input } from "~/shared/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/shared/ui/select";

/** 좁은 화면은 2열로 채우고, 넓은 화면은 한 줄에 내용 폭으로 둔다. */
const TRIGGER = "w-full sm:w-auto sm:min-w-32";

/** 한 번에 그리는 줄 수. 졸업생이 쌓이면 수천 명이 되므로 나머지는 `더 보기`로 잇는다. */
const PAGE_SIZE = 200;

const SORT_LABELS: Record<RosterSort, string> = {
  name: "이름순",
  cohort: "최신 기수순",
  approved: "최근 승인순",
};

/** 네 드롭다운이 나란히 있어 `전체`만으로는 무엇의 전체인지 모른다. 트리거에 그대로 보이는 이름이다. */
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

function OptionCount({ count }: { count: number }) {
  return (
    <span className="ml-auto text-muted-foreground tabular-nums">{count}</span>
  );
}

function suspensionLabel(member: RosterMember, now: number): string {
  const end = describeSuspensionEnd(member.suspension_expires_at, now);
  return end ? `정지 중 · ${end.label}까지` : "정지 중 · 무기한";
}

/**
 * 한 사용자에게 할 수 있는 관리. 앱 관리자는 정지할 수 없고(먼저 관리자에서 내려야 한다), 유형은
 * 재학생과 졸업생 사이에서만 바꾼다(§16.12). 할 일이 없으면 메뉴를 두지 않는다.
 */
function MemberActions({
  member,
  suspended,
  onSuspension,
  onTypeChange,
}: {
  member: RosterMember;
  suspended: boolean;
  onSuspension: () => void;
  onTypeChange: () => void;
}) {
  const canSuspend = suspended || !member.is_app_admin;
  const canChangeType =
    member.profile_type === "student" || member.profile_type === "alumni";
  if (!canSuspend && !canChangeType) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            className="text-muted-foreground"
            aria-label={`${member.name} 관리`}
          />
        }
      >
        <MoreHorizontalIcon className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {canChangeType ? (
          <DropdownMenuItem onClick={onTypeChange}>
            {member.profile_type === "student"
              ? "졸업생으로 전환"
              : "재학생으로 전환"}
          </DropdownMenuItem>
        ) : null}
        {canSuspend ? (
          <DropdownMenuItem
            variant={suspended ? "default" : "destructive"}
            onClick={onSuspension}
          >
            {suspended ? "정지 해제" : "정지"}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function downloadCsv(members: RosterMember[]) {
  const url = URL.createObjectURL(
    new Blob([rosterCsv(members)], { type: "text/csv;charset=utf-8" }),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `kmla-members-${getKoreaDateIso()}.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function RosterScreen({ members }: { members: RosterMember[] }) {
  const [type, setType] = useState<RosterType>("all");
  const [group, setGroup] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<RosterSort>("name");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [status, setStatus] = useState<RosterStatus>("all");
  const [target, setTarget] = useState<RosterMember | null>(null);
  const [typeTarget, setTypeTarget] = useState<RosterMember | null>(null);
  const closeDialog = useCallback(() => setTarget(null), []);
  const closeTypeDialog = useCallback(() => setTypeTarget(null), []);
  const now = useClientNow();

  const typeCounts = useMemo(() => rosterTypeCounts(members), [members]);
  // 유형·상태를 바꾸거나 마지막 정지가 끝나 고른 상태나 기수가 항목에서 빠지면 전체로 돌린다.
  // 표시만 바꾸면 숨은 선택이 항목이 돌아올 때 되살아나므로 상태 자체를 렌더 중에 고친다.
  const settled = useMemo(
    () => settleRosterSelection(members, { type, status, group }, now),
    [members, type, status, group, now],
  );
  if (settled.status !== status) setStatus(settled.status);
  if (settled.group !== group) setGroup(settled.group);
  const activeStatus = settled.status;
  const activeGroup = settled.group;
  const statusCounts = useMemo(
    () => rosterStatusCounts(members, type, now),
    [members, type, now],
  );
  const groups = useMemo(
    () => rosterGroups(members, type, activeStatus, now),
    [members, type, activeStatus, now],
  );
  const visible = useMemo(
    () =>
      filterRoster(
        members,
        {
          type,
          group: activeGroup,
          query,
          sort,
          status: activeStatus,
        },
        now,
      ),
    [members, type, activeGroup, query, sort, activeStatus, now],
  );

  return (
    <div className="px-0 py-4 md:px-4">
      <Card className="rounded-none md:rounded-xl">
        <CardHeader className="gap-4">
          <div className="flex items-center justify-between gap-3">
            <CardTitle>승인된 사용자 {members.length}명</CardTitle>
            <Button
              variant="outline"
              size="sm"
              disabled={!visible.length}
              onClick={() => downloadCsv(visible)}
            >
              <DownloadIcon />
              CSV
            </Button>
          </div>

          <Input
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setLimit(PAGE_SIZE);
            }}
            placeholder="이름, 공개 ID 또는 부서"
            aria-label="사용자 검색"
            className="[&::-webkit-search-cancel-button]:appearance-none"
          />

          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            <Select
              value={type}
              items={TYPE_LABELS}
              onValueChange={(value) => {
                if (!value) return;
                setType(value);
                setGroup(null);
                setLimit(PAGE_SIZE);
              }}
            >
              <SelectTrigger aria-label="사용자 유형" className={TRIGGER}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false} align="start">
                {ROSTER_TYPES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {TYPE_LABELS[value]}
                    <OptionCount count={typeCounts[value]} />
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={activeGroup ?? ALL_GROUPS}
              items={{
                [ALL_GROUPS]: "모든 기수",
                ...Object.fromEntries(
                  groups.map((item) => [item.key, item.label]),
                ),
              }}
              // 기수가 하나뿐이어도 열어 두어야 조작 직후 잠겨 고장처럼 보이지 않는다. 고를 기수가 없을 때만 잠근다.
              disabled={!groups.length}
              onValueChange={(value) => {
                setGroup(!value || value === ALL_GROUPS ? null : value);
                setLimit(PAGE_SIZE);
              }}
            >
              <SelectTrigger aria-label="기수" className={TRIGGER}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false} align="start">
                <SelectItem value={ALL_GROUPS}>모든 기수</SelectItem>
                {groups.map((item) => (
                  <SelectItem key={item.key} value={item.key}>
                    {item.label}
                    <OptionCount count={item.count} />
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={activeStatus}
              items={STATUS_LABELS}
              onValueChange={(value) => {
                if (!value) return;
                setStatus(value);
                setLimit(PAGE_SIZE);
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
                    disabled={value !== "all" && !statusCounts[value]}
                  >
                    {STATUS_LABELS[value]}
                    <OptionCount count={statusCounts[value]} />
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={sort}
              items={SORT_LABELS}
              onValueChange={(value) => {
                if (value) setSort(value);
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
          </div>

          <p className="text-sm text-muted-foreground" aria-live="polite">
            {visible.length}명
          </p>
        </CardHeader>

        <CardContent className="px-0">
          {visible.length ? (
            <ul>
              {visible.slice(0, limit).map((member) => (
                <AdminPersonRow
                  key={member.profile_id}
                  person={member}
                  status={
                    <>
                      {member.is_app_admin ? (
                        <Badge variant="secondary">앱 관리자</Badge>
                      ) : null}
                      {isSuspendedNow(member, now) ? (
                        <Badge variant="destructive">
                          {suspensionLabel(member, now)}
                        </Badge>
                      ) : null}
                    </>
                  }
                  action={
                    <MemberActions
                      member={member}
                      suspended={isSuspendedNow(member, now)}
                      onSuspension={() =>
                        setTarget({
                          ...member,
                          is_suspended: isSuspendedNow(member, now),
                        })
                      }
                      onTypeChange={() => setTypeTarget(member)}
                    />
                  }
                />
              ))}
            </ul>
          ) : (
            <p className="px-4 py-8 text-center text-sm text-muted-foreground">
              조건에 맞는 사용자가 없습니다.
            </p>
          )}
          {visible.length > limit ? (
            <div className="flex justify-center px-4 pt-4">
              <Button
                variant="outline"
                onClick={() => setLimit((current) => current + PAGE_SIZE)}
              >
                더 보기 ({visible.length - limit}명 남음)
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>
      <SuspensionDialog
        key={target?.profile_id ?? "closed"}
        member={target}
        onOpenChange={closeDialog}
      />
      <ProfileTypeDialog
        key={`type-${typeTarget?.profile_id ?? "closed"}`}
        member={typeTarget}
        onOpenChange={closeTypeDialog}
      />
    </div>
  );
}

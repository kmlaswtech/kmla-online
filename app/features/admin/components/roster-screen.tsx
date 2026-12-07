import { DownloadIcon, MoreHorizontalIcon } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import { AdminPersonRow } from "~/features/admin/components/member-list";
import { ProfileTypeDialog } from "~/features/admin/components/profile-type-dialog";
import { SuspensionDialog } from "~/features/admin/components/suspension-dialog";
import { formatProfileType } from "~/features/admin/model/format";
import {
  filterRoster,
  ROSTER_TYPES,
  rosterCsv,
  rosterGroups,
  rosterTypeCounts,
  type RosterSort,
  type RosterType,
} from "~/features/admin/model/roster";
import type { RosterMember } from "~/features/admin/model/types";
// 배럴(`~/features/auth`)은 인증 화면 컴포넌트까지 끌고 온다. 표시 함수만 필요하다.
import { describeSuspensionEnd } from "~/features/auth/model/suspension";
import { useClientNow } from "~/shared/hooks/use-client-now";
import { getKoreaDateIso } from "~/shared/lib/korea-date";
import { cn } from "~/shared/lib/utils";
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
import { NativeSelect, NativeSelectOption } from "~/shared/ui/native-select";

/** 한 번에 그리는 줄 수. 졸업생이 쌓이면 수천 명이 되므로 나머지는 `더 보기`로 잇는다. */
const PAGE_SIZE = 200;

const SORT_LABELS: Record<RosterSort, string> = {
  name: "이름순",
  cohort: "최신 기수순",
  approved: "최근 승인순",
};

function typeLabel(type: RosterType): string {
  return type === "all" ? "전체" : formatProfileType(type);
}

function suspensionLabel(member: RosterMember, now: number): string {
  const end = describeSuspensionEnd(member.suspension_expires_at, now);
  return end ? `정지 중 · ${end.label}까지` : "정지 중 · 무기한";
}

/** 목록을 연 뒤 해제 시각이 지났으면 더는 정지 중이 아니다. 해제 대신 다시 정지할 수 있다. */
function isSuspendedNow(member: RosterMember, now: number): boolean {
  return (
    member.is_suspended &&
    (member.suspension_expires_at === null ||
      Date.parse(member.suspension_expires_at) > now)
  );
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
              : "재학생으로 되돌리기"}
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
  const [suspendedOnly, setSuspendedOnly] = useState(false);
  const [target, setTarget] = useState<RosterMember | null>(null);
  const [typeTarget, setTypeTarget] = useState<RosterMember | null>(null);
  const closeDialog = useCallback(() => setTarget(null), []);
  const closeTypeDialog = useCallback(() => setTypeTarget(null), []);
  const now = useClientNow();

  const typeCounts = useMemo(() => rosterTypeCounts(members), [members]);
  const groups = useMemo(() => rosterGroups(members, type), [members, type]);
  const suspendedCount = useMemo(
    () => members.filter((member) => member.is_suspended).length,
    [members],
  );
  // 마지막 정지를 해제하면 필터 칩이 사라지므로, 걸린 채로 빈 목록에 갇히지 않게 함께 푼다.
  const onlySuspended = suspendedOnly && suspendedCount > 0;
  const visible = useMemo(
    () =>
      filterRoster(members, {
        type,
        group,
        query,
        sort,
        suspendedOnly: onlySuspended,
      }),
    [members, type, group, query, sort, onlySuspended],
  );

  const chip = (selected: boolean) =>
    cn(
      "shrink-0 rounded-full border px-3 py-1 text-sm whitespace-nowrap transition-colors",
      selected
        ? "border-action bg-action text-action-foreground"
        : "hover:bg-muted",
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

          <div
            role="group"
            aria-label="사용자 유형"
            className="flex gap-2 overflow-x-auto"
          >
            {ROSTER_TYPES.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={type === value}
                className={chip(type === value)}
                onClick={() => {
                  setType(value);
                  setGroup(null);
                  setLimit(PAGE_SIZE);
                }}
              >
                {typeLabel(value)} {typeCounts[value]}
              </button>
            ))}
            {suspendedCount ? (
              <button
                type="button"
                aria-pressed={onlySuspended}
                className={chip(onlySuspended)}
                onClick={() => {
                  setSuspendedOnly(!onlySuspended);
                  setLimit(PAGE_SIZE);
                }}
              >
                정지 중 {suspendedCount}
              </button>
            ) : null}
          </div>

          {groups.length > 1 ? (
            <div
              role="group"
              aria-label="기수"
              className="flex flex-wrap gap-1.5"
            >
              <button
                type="button"
                aria-pressed={group === null}
                className={chip(group === null)}
                onClick={() => {
                  setGroup(null);
                  setLimit(PAGE_SIZE);
                }}
              >
                전체
              </button>
              {groups.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  aria-pressed={group === item.key}
                  className={chip(group === item.key)}
                  onClick={() => {
                    setGroup(group === item.key ? null : item.key);
                    setLimit(PAGE_SIZE);
                  }}
                >
                  {item.label}{" "}
                  <span className="tabular-nums opacity-70">{item.count}</span>
                </button>
              ))}
            </div>
          ) : null}

          <div className="flex gap-2">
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
            <NativeSelect
              value={sort}
              onChange={(event) => setSort(event.target.value as RosterSort)}
              aria-label="정렬"
              className="shrink-0"
            >
              {Object.entries(SORT_LABELS).map(([value, label]) => (
                <NativeSelectOption key={value} value={value}>
                  {label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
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

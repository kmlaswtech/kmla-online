import { DownloadIcon, MoreHorizontalIcon } from "lucide-react";
import { useCallback, useState } from "react";

import { AdminPersonRow } from "~/features/admin/components/member-list";
import { ProfileAcademicsDialog } from "~/features/admin/components/profile-academics-dialog";
import { ProfileTypeDialog } from "~/features/admin/components/profile-type-dialog";
import {
  RosterFilterBar,
  RosterMoreButton,
  useRosterFilter,
} from "~/features/admin/components/roster-filter";
import { SuspensionDialog } from "~/features/admin/components/suspension-dialog";
import { isSuspendedNow, rosterCsv } from "~/features/admin/model/roster";
import type { RosterMember } from "~/features/admin/model/types";
// 배럴(`~/features/auth`)은 인증 화면 컴포넌트까지 끌고 온다. 표시 함수만 필요하다.
import { describeSuspensionEnd } from "~/features/auth/model/suspension";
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

function suspensionLabel(member: RosterMember, now: number): string {
  const end = describeSuspensionEnd(member.suspension_expires_at, now);
  return end ? `정지 중 · ${end.label}까지` : "정지 중 · 무기한";
}

/**
 * 한 사용자에게 할 수 있는 관리. 앱 관리자는 정지할 수 없고(먼저 관리자에서 내려야 한다), 학적 정보와
 * 유형은 재학생과 졸업생만 고친다(교사는 학적 정보가 없다). 할 일이 없으면 메뉴를 두지 않는다.
 */
function MemberActions({
  member,
  suspended,
  onSuspension,
  onTypeChange,
  onAcademicsChange,
}: {
  member: RosterMember;
  suspended: boolean;
  onSuspension: () => void;
  onTypeChange: () => void;
  onAcademicsChange: () => void;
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
          <DropdownMenuItem onClick={onAcademicsChange}>
            학적 정보 수정
          </DropdownMenuItem>
        ) : null}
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
  const filter = useRosterFilter(members);
  const { now, visible } = filter;
  const [target, setTarget] = useState<RosterMember | null>(null);
  const [typeTarget, setTypeTarget] = useState<RosterMember | null>(null);
  const closeDialog = useCallback(() => setTarget(null), []);
  const [academicsTarget, setAcademicsTarget] = useState<RosterMember | null>(
    null,
  );
  const closeTypeDialog = useCallback(() => setTypeTarget(null), []);
  const closeAcademicsDialog = useCallback(() => setAcademicsTarget(null), []);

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

          <RosterFilterBar filter={filter} searchLabel="사용자 검색" />
        </CardHeader>

        <CardContent className="px-0">
          {visible.length ? (
            <ul>
              {filter.shown.map((member) => (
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
                      onAcademicsChange={() => setAcademicsTarget(member)}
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
          <RosterMoreButton filter={filter} />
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
      <ProfileAcademicsDialog
        key={`academics-${academicsTarget?.profile_id ?? "closed"}`}
        member={academicsTarget}
        onOpenChange={closeAcademicsDialog}
      />
    </div>
  );
}

import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useFetcher } from "react-router";

import { getProfileAcademics } from "~/features/admin/data/queries";
import type {
  AdminActionResult,
  ProfileAcademics,
  RosterMember,
} from "~/features/admin/model/types";
import { formatCohort } from "~/features/profiles/model/format";
import { Button } from "~/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/shared/ui/dialog";
import { Input } from "~/shared/ui/input";
import { Spinner } from "~/shared/ui/spinner";
import { Switch } from "~/shared/ui/switch";

/**
 * 기수·복학생 여부·학번 수정. 목록에는 학번이 없어서 열 때 그 사람의 현재 값을 읽어 채운다. 현재 비밀번호를
 * 받아 전체 인원 route action으로 보낸다. 대상이 바뀌면 호출자가 `key`로 다시 마운트해 입력과 이전 결과를 비운다.
 */
export function ProfileAcademicsDialog({
  member,
  onOpenChange,
}: {
  member: RosterMember | null;
  onOpenChange: (open: boolean) => void;
}) {
  const fetcher = useFetcher<AdminActionResult>();
  const pending = fetcher.state !== "idle";
  const profileId = member?.profile_id ?? null;
  // 다시 열 때 저장 전 값이 잠깐이라도 채워지지 않도록 캐시를 남기지 않는다.
  const current = useQuery({
    queryKey: ["admin", "profile-academics", profileId],
    queryFn: () => getProfileAcademics(profileId!),
    enabled: profileId !== null,
    gcTime: 0,
  });

  // 성공하면 닫는다. 목록은 route action 뒤 loader 재검증으로 갱신된다.
  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data?.ok) onOpenChange(false);
  }, [fetcher.state, fetcher.data, onOpenChange]);

  return (
    <Dialog
      open={member !== null}
      onOpenChange={(next) => !next && !pending && onOpenChange(false)}
    >
      <DialogContent className="sm:max-w-md" showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>학적 정보 수정</DialogTitle>
          <DialogDescription>
            {`${member?.name}님의 기수, 복학생 여부, 학번을 고칩니다. 공식 그룹 멤버십이 함께 바뀝니다.`}
          </DialogDescription>
        </DialogHeader>

        {current.data && member ? (
          <AcademicsForm
            fetcher={fetcher}
            member={member}
            initial={current.data}
            pending={pending}
            onCancel={() => onOpenChange(false)}
          />
        ) : current.isError ? (
          <p role="alert" className="text-sm text-destructive">
            학적 정보를 불러오지 못했습니다. 목록을 새로고침해 주세요.
          </p>
        ) : (
          <div className="flex justify-center py-8" aria-busy="true">
            <Spinner aria-label="학적 정보를 불러오는 중" />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function AcademicsForm({
  fetcher,
  member,
  initial,
  pending,
  onCancel,
}: {
  fetcher: ReturnType<typeof useFetcher<AdminActionResult>>;
  member: RosterMember;
  initial: ProfileAcademics;
  pending: boolean;
  onCancel: () => void;
}) {
  const [cohort, setCohort] = useState(String(initial.cohort));
  const [returning, setReturning] = useState(initial.isReturningStudent);
  const [studentNumber, setStudentNumber] = useState(
    initial.studentNumber ?? "",
  );
  const isStudent = member.profile_type === "student";
  const changed =
    cohort.trim() !== String(initial.cohort) ||
    returning !== initial.isReturningStudent ||
    studentNumber.trim() !== (initial.studentNumber ?? "");
  const cohortNumber = Number(cohort);
  const preview =
    cohort.trim() &&
    Number.isInteger(cohortNumber) &&
    cohortNumber >= 1 &&
    cohortNumber <= 100
      ? formatCohort(cohortNumber, returning)
      : null;

  return (
    <fetcher.Form method="post" className="grid gap-4">
      <input type="hidden" name="intent" value="set-academics" />
      <input type="hidden" name="profileId" value={member.profile_id} />

      <label
        htmlFor="profile-academics-cohort"
        className="grid gap-1.5 text-sm font-medium"
      >
        기수
        <Input
          id="profile-academics-cohort"
          name="cohort"
          type="number"
          inputMode="numeric"
          min={1}
          max={100}
          step={1}
          required
          value={cohort}
          onChange={(event) => setCohort(event.target.value)}
        />
      </label>

      <div className="flex items-start justify-between gap-4">
        <div className="grid gap-1">
          <label
            htmlFor="profile-academics-returning"
            className="text-sm font-medium"
          >
            복학생
          </label>
          <p
            id="profile-academics-returning-hint"
            className="text-xs text-muted-foreground"
          >
            {preview
              ? `프로필에 ${preview}로 표시됩니다.`
              : "다음 기수와 함께 졸업합니다."}
          </p>
        </div>
        <Switch
          id="profile-academics-returning"
          name="returning"
          checked={returning}
          onCheckedChange={setReturning}
          aria-describedby="profile-academics-returning-hint"
          className="mt-0.5"
        />
      </div>

      {/* 안내 문구를 레이블 밖에 두어 입력란 이름이 `학번`으로만 읽히게 한다. */}
      <div className="grid gap-1.5">
        <label
          htmlFor="profile-academics-student-number"
          className="grid gap-1.5 text-sm font-medium"
        >
          학번
          <Input
            id="profile-academics-student-number"
            name="studentNumber"
            type="text"
            inputMode="numeric"
            pattern="[0-9]{6}"
            maxLength={6}
            autoComplete="off"
            required={isStudent}
            value={studentNumber}
            onChange={(event) => setStudentNumber(event.target.value)}
            aria-describedby="profile-academics-student-number-hint"
          />
        </label>
        <p
          id="profile-academics-student-number-hint"
          className="text-xs text-muted-foreground"
        >
          {isStudent
            ? "숫자 6자리. 재학생은 학번이 필요합니다."
            : "숫자 6자리. 졸업생은 비워 둘 수 있습니다."}
        </p>
      </div>

      <label
        htmlFor="profile-academics-password"
        className="grid gap-1.5 text-sm font-medium"
      >
        현재 비밀번호
        <Input
          id="profile-academics-password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
        />
      </label>

      {fetcher.data?.error && !pending ? (
        <p role="alert" className="text-sm text-destructive">
          {fetcher.data.error}
        </p>
      ) : null}

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={onCancel}
        >
          취소
        </Button>
        <Button type="submit" disabled={pending || !changed}>
          {pending ? <Spinner data-icon="inline-start" /> : null}
          저장
        </Button>
      </DialogFooter>
    </fetcher.Form>
  );
}

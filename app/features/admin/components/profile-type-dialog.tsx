import { useEffect } from "react";
import { useFetcher } from "react-router";

import type {
  AdminActionResult,
  RosterMember,
} from "~/features/admin/model/types";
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

/**
 * 재학생·졸업생 유형 수정. 3월 1일 졸업 전환을 바로잡는 데 쓴다. 현재 비밀번호를 받아 전체
 * 인원 route action으로 보낸다. 대상이 바뀌면 호출자가 `key`로 다시 마운트해 입력과 이전 결과를 비운다.
 */
export function ProfileTypeDialog({
  member,
  onOpenChange,
}: {
  member: RosterMember | null;
  onOpenChange: (open: boolean) => void;
}) {
  const fetcher = useFetcher<AdminActionResult>();
  const pending = fetcher.state !== "idle";
  const toStudent = member?.profile_type === "alumni";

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
          <DialogTitle>
            {toStudent ? "재학생으로 전환할까요?" : "졸업생으로 전환할까요?"}
          </DialogTitle>
          <DialogDescription>
            {toStudent
              ? `${member?.name}님을 재학생으로 전환합니다. 반·기숙사 방·부서는 본인이 다시 입력합니다. 알림은 보내지 않습니다.`
              : `${member?.name}님을 졸업생으로 전환하고 반·기숙사 방·부서를 비웁니다. 본인에게 졸업 전환 알림이 갑니다.`}
          </DialogDescription>
        </DialogHeader>

        <fetcher.Form method="post" className="grid gap-4">
          <input type="hidden" name="intent" value="set-type" />
          <input type="hidden" name="profileId" value={member?.profile_id} />
          <input
            type="hidden"
            name="type"
            value={toStudent ? "student" : "alumni"}
          />

          {toStudent ? (
            // 안내 문구를 레이블 밖에 두어 입력란 이름이 `학번`으로만 읽히게 한다.
            <div className="grid gap-1.5">
              <label
                htmlFor="profile-type-student-number"
                className="grid gap-1.5 text-sm font-medium"
              >
                학번
                <Input
                  id="profile-type-student-number"
                  name="studentNumber"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  autoComplete="off"
                  aria-describedby="profile-type-student-number-hint"
                />
              </label>
              <p
                id="profile-type-student-number-hint"
                className="text-xs text-muted-foreground"
              >
                비워 두면 프로필에 있는 학번을 씁니다. 학번이 없으면 입력해야
                합니다.
              </p>
            </div>
          ) : null}

          <label
            htmlFor="profile-type-password"
            className="grid gap-1.5 text-sm font-medium"
          >
            현재 비밀번호
            <Input
              id="profile-type-password"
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
              onClick={() => onOpenChange(false)}
            >
              취소
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? <Spinner data-icon="inline-start" /> : null}
              {toStudent ? "재학생으로 전환" : "졸업생으로 전환"}
            </Button>
          </DialogFooter>
        </fetcher.Form>
      </DialogContent>
    </Dialog>
  );
}

import { useEffect, useState } from "react";
import { useFetcher } from "react-router";

import { CandidatePicker } from "~/features/admin/components/candidate-picker";
import { AdminPersonRow } from "~/features/admin/components/member-list";
import type {
  AdminActionResult,
  AdminMember,
  RosterMember,
} from "~/features/admin/model/types";
import { ConfirmDialog } from "~/shared/components/confirm-dialog";
import { toast } from "~/shared/lib/toast";
import { Badge } from "~/shared/ui/badge";
import { Button } from "~/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/shared/ui/card";
import { Input } from "~/shared/ui/input";
import { Label } from "~/shared/ui/label";

export function AdminReauthentication() {
  const fetcher = useFetcher<AdminActionResult>();
  const busy = fetcher.state !== "idle";
  return (
    <div className="mx-auto max-w-md px-4 py-10">
      <Card>
        <CardHeader>
          <CardTitle>비밀번호 확인</CardTitle>
          <p className="text-sm text-muted-foreground">
            관리자 명단은 민감한 정보입니다. 현재 계정의 비밀번호를 다시 입력해
            주세요.
          </p>
        </CardHeader>
        <CardContent>
          <fetcher.Form method="post" className="space-y-4">
            <input type="hidden" name="intent" value="reauthenticate" />
            <div className="space-y-2">
              <Label htmlFor="admin-password">현재 비밀번호</Label>
              <Input
                id="admin-password"
                name="password"
                type="password"
                autoComplete="current-password"
                required
              />
            </div>
            {fetcher.data?.error ? (
              <p role="alert" className="text-sm text-destructive">
                {fetcher.data.error}
              </p>
            ) : null}
            <Button type="submit" className="w-full" disabled={busy}>
              {busy ? "확인 중..." : "확인"}
            </Button>
          </fetcher.Form>
        </CardContent>
      </Card>
    </div>
  );
}

/** 확인 창에 필요한 만큼. 현재 관리자와 후보(전체 인원 목록) 어느 쪽에서든 고른다. */
type AdminTarget = Pick<
  AdminMember,
  "profile_id" | "name" | "pub_id" | "is_app_admin"
>;

export function AppAdminsScreen({
  roster,
  candidates,
}: {
  roster: AdminMember[];
  candidates: RosterMember[];
}) {
  const fetcher = useFetcher<AdminActionResult>();
  const [target, setTarget] = useState<AdminTarget | null>(null);
  const busy = fetcher.state !== "idle";
  // 후보 목록(전체 인원)에는 본인 표시가 없어 현재 명단의 `나`로 찾는다.
  const selfId = roster.find((person) => person.is_self)?.profile_id;
  // 후보가 수백 줄이라 목록 아래 문구는 화면 밖에 있기 쉽다. 결과가 오면 토스트로 알린다.
  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data?.error)
      toast.error(fetcher.data.error);
  }, [fetcher.state, fetcher.data]);

  const submit = () => {
    if (!target) return;
    void fetcher.submit(
      {
        intent: "set-admin",
        profileId: String(target.profile_id),
        enabled: String(!target.is_app_admin),
      },
      { method: "post" },
    );
    setTarget(null);
  };
  return (
    <div className="space-y-6 px-0 py-4 md:px-4">
      <Card className="rounded-none md:rounded-xl">
        <CardHeader>
          <CardTitle>앱 관리자 {roster.length}명</CardTitle>
        </CardHeader>
        <CardContent className="px-0">
          <ul>
            {roster.map((person) => (
              <AdminPersonRow
                key={person.profile_id}
                person={person}
                status={<Badge variant="secondary">앱 관리자</Badge>}
                action={
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={() => setTarget(person)}
                  >
                    권한 해제
                  </Button>
                }
              />
            ))}
          </ul>
        </CardContent>
      </Card>
      <CandidatePicker
        label="앱 관리자 후보"
        candidates={candidates}
        status={(person) => (
          <>
            {person.profile_id === selfId ? <Badge>나</Badge> : null}
            {person.is_app_admin ? (
              <Badge variant="secondary">앱 관리자</Badge>
            ) : null}
          </>
        )}
        action={(person) => (
          <Button
            size="sm"
            variant="outline"
            disabled={person.is_app_admin}
            onClick={() => setTarget(person)}
          >
            관리자 임명
          </Button>
        )}
      />
      {target ? (
        <ConfirmDialog
          title={
            target.is_app_admin ? "앱 관리자 강등 확인" : "앱 관리자 임명 확인"
          }
          description={`${target.name}(@${target.pub_id})님의 역할을 ${target.is_app_admin ? "일반 사용자로 강등" : "앱 관리자로 임명"}합니다. 대상과 역할 변경이 맞는지 확인해 주세요.`}
          confirmLabel={target.is_app_admin ? "강등" : "임명"}
          destructive={target.is_app_admin}
          pending={busy}
          onCancel={() => setTarget(null)}
          onConfirm={submit}
        />
      ) : null}
    </div>
  );
}

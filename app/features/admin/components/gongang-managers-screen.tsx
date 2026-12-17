import { useEffect, useMemo, useState } from "react";
import { useFetcher } from "react-router";

import { CandidatePicker } from "~/features/admin/components/candidate-picker";
import { AdminPersonRow } from "~/features/admin/components/member-list";
import type {
  AcceptedUser,
  AdminActionResult,
  RosterMember,
} from "~/features/admin/model/types";
import { ConfirmDialog } from "~/shared/components/confirm-dialog";
import { toast } from "~/shared/lib/toast";
import { Badge } from "~/shared/ui/badge";
import { Button } from "~/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/shared/ui/card";

/** 확인 창에 필요한 만큼. 현재 관리자와 후보(전체 인원 목록) 어느 쪽에서든 고른다. */
type ManagerTarget = Pick<
  AcceptedUser,
  "profile_id" | "name" | "pub_id" | "has_gongang_manage"
>;

export function GongangManagersScreen({
  managers,
  candidates,
}: {
  managers: AcceptedUser[];
  candidates: RosterMember[];
}) {
  const fetcher = useFetcher<AdminActionResult>();
  const [target, setTarget] = useState<ManagerTarget | null>(null);
  // 후보는 전체 인원 목록이라 공강 권한을 모른다. 현재 관리자 명단으로 표시한다.
  const managerIds = useMemo(
    () => new Set(managers.map((manager) => manager.profile_id)),
    [managers],
  );
  const busy = fetcher.state !== "idle";
  // 후보가 수백 줄이라 목록 아래 문구는 화면 밖에 있기 쉽다. 결과가 오면 토스트로 알린다.
  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data?.error)
      toast.error(fetcher.data.error);
  }, [fetcher.state, fetcher.data]);
  const submit = () => {
    if (!target) return;
    void fetcher.submit(
      {
        intent: "set-manager",
        profileId: String(target.profile_id),
        enabled: String(!target.has_gongang_manage),
      },
      { method: "post" },
    );
    setTarget(null);
  };
  return (
    <div className="space-y-6 px-0 py-4 md:px-4">
      <MemberCard
        title={`현재 관리자 ${managers.length}명`}
        people={managers}
        empty="현재 공강 관리자가 없습니다."
        action={(person) => (
          <Button
            size="sm"
            variant="destructive"
            onClick={() => setTarget(person)}
          >
            권한 회수
          </Button>
        )}
      />
      <CandidatePicker
        label="공강 관리자 후보"
        candidates={candidates}
        status={(person) =>
          managerIds.has(person.profile_id) ? (
            <Badge variant="secondary">공강 관리자</Badge>
          ) : null
        }
        action={(person) => (
          <Button
            size="sm"
            variant="outline"
            disabled={managerIds.has(person.profile_id)}
            onClick={() => setTarget({ ...person, has_gongang_manage: false })}
          >
            권한 부여
          </Button>
        )}
      />
      {target ? (
        <ConfirmDialog
          title={
            target.has_gongang_manage
              ? "공강 관리 권한 회수"
              : "공강 관리 권한 부여"
          }
          description={`${target.name}(@${target.pub_id})님의 공강 관리 권한을 ${target.has_gongang_manage ? "회수" : "부여"}합니다.`}
          confirmLabel={target.has_gongang_manage ? "회수" : "부여"}
          destructive={target.has_gongang_manage}
          pending={busy}
          onCancel={() => setTarget(null)}
          onConfirm={submit}
        />
      ) : null}
    </div>
  );
}

function MemberCard({
  title,
  people,
  empty,
  action,
}: {
  title: string;
  people: AcceptedUser[];
  empty: string;
  action: (person: AcceptedUser) => React.ReactNode;
}) {
  return (
    <Card className="rounded-none md:rounded-xl">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="px-0">
        {people.length ? (
          <ul>
            {people.map((person) => (
              <AdminPersonRow
                key={person.profile_id}
                person={person}
                status={<Badge variant="secondary">공강 관리자</Badge>}
                action={action(person)}
              />
            ))}
          </ul>
        ) : (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">
            {empty}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

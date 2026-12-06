import { useState } from "react";
import { Link, useFetcher } from "react-router";

import { GroupJoinRequestDialog } from "~/features/groups/components/group-confirm-dialog";
import type {
  GroupJoinMethod,
  GroupMembershipState,
} from "~/features/groups/model/types";
import { cn } from "~/shared/lib/utils";
import { Button } from "~/shared/ui/button";
import { Spinner } from "~/shared/ui/spinner";

interface MembershipGroup {
  group_id: string;
  slug: string;
  name: string;
  /** 공식 그룹은 자동 가입만 있어 `null`이다. */
  join_method: GroupJoinMethod | null;
  membership_state: GroupMembershipState;
}

/**
 * 그룹을 볼 수 있는 사람에게 가입 방식대로 가입·요청 버튼을 준다(§7.5). 누가 볼 수 있는지는 서버가
 * 공개 대상으로 정하므로 사용자 유형은 여기서 따지지 않는다.
 */
export function GroupMembershipAction({
  group,
  profileId,
  memberLabel = "열기",
  joinLabel = "가입",
  fullWidth = false,
}: {
  group: MembershipGroup;
  profileId: number;
  memberLabel?: string | null;
  joinLabel?: string;
  fullWidth?: boolean;
}) {
  const fetcher = useFetcher<{ error?: string; ok?: boolean }>();
  const pending = fetcher.state !== "idle";
  const actionError = fetcher.data?.error ?? null;
  const [confirmOpen, setConfirmOpen] = useState(false);
  const buttonClassName = fullWidth ? "w-full" : undefined;

  if (group.membership_state === "member") {
    if (!memberLabel) return null;

    return (
      <Button
        variant="outline"
        className={buttonClassName}
        nativeButton={false}
        render={<Link to={`/groups/${group.slug}`} />}
      >
        {memberLabel}
      </Button>
    );
  }

  const requested = group.membership_state === "requested";
  if (!requested && group.join_method === null) return null;

  // 승인 가입 그룹의 새 요청만 확인한다. 자유 가입과 요청 취소는 바로 제출한다.
  const needsConfirm = !requested && group.join_method === "approval";

  return (
    <div className={cn(fullWidth && "w-full")}>
      {needsConfirm ? (
        <>
          <Button
            type="button"
            className={buttonClassName}
            disabled={pending}
            onClick={() => setConfirmOpen(true)}
          >
            {pending ? <Spinner data-icon="inline-start" /> : null}
            가입 요청
          </Button>
          <GroupJoinRequestDialog
            open={confirmOpen}
            onOpenChange={setConfirmOpen}
            groupName={group.name}
            pending={pending}
            onConfirm={() => {
              setConfirmOpen(false);
              void fetcher.submit(
                {
                  intent: "request",
                  groupId: group.group_id,
                  profileId: String(profileId),
                },
                { method: "post" },
              );
            }}
          />
        </>
      ) : (
        <fetcher.Form method="post">
          <input
            type="hidden"
            name="intent"
            value={requested ? "cancel-request" : "join"}
          />
          <input type="hidden" name="groupId" value={group.group_id} />
          <input type="hidden" name="profileId" value={profileId} />
          <Button
            type="submit"
            variant={requested ? "outline" : "default"}
            className={buttonClassName}
            disabled={pending}
          >
            {pending ? <Spinner data-icon="inline-start" /> : null}
            {requested ? "가입 요청 취소" : joinLabel}
          </Button>
        </fetcher.Form>
      )}
      {actionError ? (
        <p
          role="alert"
          className={cn(
            "text-destructive",
            fullWidth ? "mt-2 text-sm" : "mt-1 text-xs",
          )}
        >
          {actionError}
        </p>
      ) : null}
    </div>
  );
}

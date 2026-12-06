import type { GroupDetail } from "~/features/groups/model/types";
import type { GroupSettingsSection } from "~/features/groups/model/validation";
import { Button } from "~/shared/ui/button";
import { Spinner } from "~/shared/ui/spinner";

export type SettingsSection = GroupSettingsSection;

/**
 * 설정 행은 자기 값만 바꾼다. RPC는 모든 정책을 한 번에 받으므로 나머지는 지금 값을 숨은 입력으로
 * 함께 보낸다. 공식 그룹은 공개 여부·가입 방식·공개 대상을 빈 값으로 보낸다(§7.14).
 */
export function SettingsHidden({
  group,
  omit,
}: {
  group: GroupDetail;
  omit: SettingsSection;
}) {
  return (
    <>
      <input type="hidden" name="intent" value="update-settings" />
      <input type="hidden" name="groupId" value={group.group_id} />
      <input type="hidden" name="settingsSection" value={omit} />
      {omit !== "basic" ? (
        <>
          <input type="hidden" name="name" value={group.name} />
          <input type="hidden" name="description" value={group.description} />
        </>
      ) : null}
      {omit !== "access" ? (
        <>
          <input
            type="hidden"
            name="visibility"
            value={group.visibility ?? ""}
          />
          <input
            type="hidden"
            name="joinMethod"
            value={group.join_method ?? ""}
          />
          {(group.audience_profile_types ?? []).map((type) => (
            <input
              key={type}
              type="hidden"
              name="audienceProfileTypes"
              value={type}
            />
          ))}
        </>
      ) : null}
      {omit !== "notification" ? (
        <input
          type="hidden"
          name="defaultNotificationLevel"
          value={group.default_notification_level}
        />
      ) : null}
      {omit !== "identity" ? (
        <input
          type="hidden"
          name="identityPolicy"
          value={group.identity_policy}
        />
      ) : null}
      {omit !== "posting" ? (
        <input
          type="hidden"
          name="postingPolicy"
          value={group.posting_policy}
        />
      ) : null}
      {omit !== "staffRoles" ? (
        <input
          type="hidden"
          name="hideStaffRoles"
          value={String(group.hide_staff_roles)}
        />
      ) : null}
    </>
  );
}

export function FormActions({
  pending,
  cancel,
}: {
  pending: boolean;
  cancel: () => void;
}) {
  return (
    <div className="flex justify-end gap-2 pt-1">
      <Button type="button" variant="ghost" disabled={pending} onClick={cancel}>
        취소
      </Button>
      <Button type="submit" disabled={pending}>
        {pending ? <Spinner data-icon="inline-start" /> : null}
        저장
      </Button>
    </div>
  );
}

export function ActionStatus({
  data,
}: {
  data: { error?: string; ok?: boolean } | undefined;
}) {
  return data?.error ? (
    <p role="alert" className="mt-3 text-sm text-destructive">
      {data.error}
    </p>
  ) : data?.ok ? (
    <p role="status" className="mt-3 text-sm text-muted-foreground">
      변경 사항을 저장했습니다.
    </p>
  ) : null;
}

import {
  BellIcon,
  FilePenLineIcon,
  LockKeyholeIcon,
  ShieldCheckIcon,
  UserRoundCheckIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useFetcher } from "react-router";

import {
  ActionStatus,
  FormActions,
  SettingsHidden,
  type SettingsSection,
} from "~/features/groups/components/group-settings-form";
import {
  formatGroupProfileTypes,
  getGroupInviteProfileTypeLabel,
  getGroupJoinMethodLabel,
  getGroupVisibilityLabel,
} from "~/features/groups/model/format";
import type {
  GroupDetail,
  GroupJoinMethod,
  GroupProfileType,
  GroupVisibility,
} from "~/features/groups/model/types";
import { GROUP_PROFILE_TYPES } from "~/features/groups/model/validation";
import { ConfirmDialog } from "~/shared/components/confirm-dialog";
import { Button } from "~/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/shared/ui/card";
import { Checkbox } from "~/shared/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "~/shared/ui/field";
import { NativeSelect, NativeSelectOption } from "~/shared/ui/native-select";

type PolicyKind = Exclude<SettingsSection, "basic">;

/** 공개 그룹을 처음 공개할 때 미리 고르는 공개 대상. 지금까지 찾고 가입하던 범위다(§7.1). */
const DEFAULT_AUDIENCE: readonly GroupProfileType[] = ["student", "alumni"];

const SELECT_POLICY = {
  identity: {
    title: "활동 신원",
    description: "게시물과 댓글에서 이름을 표시하는 방식",
    icon: UserRoundCheckIcon,
    name: "identityPolicy",
    options: [
      ["identified", "실명만", "게시물과 댓글에 프로필 이름을 표시합니다."],
      [
        "optional_anonymous",
        "작성할 때 선택",
        "작성자가 실명 또는 익명을 선택할 수 있습니다.",
      ],
    ],
  },
  posting: {
    title: "게시물 작성",
    description: "새 게시물을 작성할 수 있는 멤버",
    icon: FilePenLineIcon,
    name: "postingPolicy",
    options: [
      ["members", "모든 멤버", "모든 멤버가 게시물을 작성할 수 있습니다."],
      [
        "staff",
        "매니저 이상",
        "소유자·관리자·매니저만 게시물을 작성할 수 있습니다.",
      ],
    ],
  },
  staffRoles: {
    title: "운영진 역할",
    description: "멤버 목록에서 운영진 역할을 표시하는 방식",
    icon: ShieldCheckIcon,
    name: "hideStaffRoles",
    options: [
      ["false", "모두에게 표시", "모든 멤버에게 운영진 역할을 표시합니다."],
      [
        "true",
        "일반 멤버에게 숨김",
        "소유자와 관리자를 제외한 멤버 목록에서는 운영진도 일반 멤버처럼 표시합니다.",
      ],
    ],
  },
  notification: {
    title: "알림 기본값",
    description: "알림 수준을 직접 고르지 않은 멤버의 그룹 알림 수준",
    icon: BellIcon,
    name: "defaultNotificationLevel",
    options: [
      [
        "all",
        "전체",
        "새 게시물과 나와 직접 관련된 활동을 앱과 Push로 받습니다.",
      ],
      [
        "direct",
        "직접 관련",
        "내 글의 댓글, 내 댓글의 답글, 멘션만 앱과 Push로 받습니다.",
      ],
    ],
  },
} as const;

const ROW_META: Record<
  PolicyKind,
  { title: string; description: string; icon: typeof BellIcon }
> = {
  access: {
    title: "공개 범위와 가입 방식",
    description: "그룹을 찾을 수 있는 사람과 새 멤버가 들어오는 방법",
    icon: LockKeyholeIcon,
  },
  identity: SELECT_POLICY.identity,
  posting: SELECT_POLICY.posting,
  staffRoles: SELECT_POLICY.staffRoles,
  notification: SELECT_POLICY.notification,
};

const ROW_NOTES: Partial<Record<PolicyKind, string>> = {
  identity:
    "변경한 정책은 앞으로 작성하는 활동부터 적용됩니다. 기존 게시물과 댓글의 신원 표시는 바뀌지 않습니다.",
  staffRoles:
    "멤버 목록에서 운영진의 역할을 숨깁니다. 소유자와 관리자는 모든 역할을 볼 수 있습니다. 게시물의 운영진 표시는 유지됩니다.",
  notification:
    "알림 수준을 직접 고르지 않은 멤버에게 바로 적용됩니다. 직접 고른 멤버는 바뀌지 않습니다.",
};

const JOIN_METHOD_DESCRIPTIONS: Record<GroupJoinMethod, string> = {
  open: "누구나 바로 가입할 수 있습니다.",
  approval: "가입 요청을 관리자가 승인합니다. 초대 링크로는 바로 가입합니다.",
};

export function PolicySettings({ group }: { group: GroupDetail }) {
  const [editing, setEditing] = useState<PolicyKind | null>(null);
  // 공식 그룹은 자동 가입만 있어 공개 범위와 가입 방식 행이 없다(§7.1).
  const kinds: readonly PolicyKind[] =
    group.kind === "official"
      ? ["notification", "identity", "posting", "staffRoles"]
      : ["access", "notification", "identity", "posting", "staffRoles"];

  return (
    <Card className="rounded-none border-x-0 md:rounded-xl md:border">
      <CardHeader className="border-b">
        <CardTitle>운영 정책</CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        <div className="divide-y">
          {kinds.map((kind) => (
            <PolicyRow
              key={kind}
              group={group}
              kind={kind}
              editing={editing === kind}
              onEdit={() => setEditing(kind)}
              onCancel={() => setEditing(null)}
            />
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function currentSelectValue(
  group: GroupDetail,
  kind: keyof typeof SELECT_POLICY,
): string {
  if (kind === "identity") return group.identity_policy;
  if (kind === "posting") return group.posting_policy;
  if (kind === "notification") return group.default_notification_level;
  return String(group.hide_staff_roles);
}

function PolicyRow({
  group,
  kind,
  editing,
  onEdit,
  onCancel,
}: {
  group: GroupDetail;
  kind: PolicyKind;
  editing: boolean;
  onEdit: () => void;
  onCancel: () => void;
}) {
  const fetcher = useFetcher<{ error?: string; ok?: boolean }>();
  const [pendingForm, setPendingForm] = useState<FormData | null>(null);
  const submitted = useRef(false);
  const pending = fetcher.state !== "idle";
  const meta = ROW_META[kind];
  const Icon = meta.icon;
  const note = ROW_NOTES[kind];

  useEffect(() => {
    if (fetcher.state !== "idle" || !submitted.current) return;
    submitted.current = false;
    if (fetcher.data?.ok) queueMicrotask(onCancel);
  }, [fetcher.data, fetcher.state, onCancel]);

  const goesPublic =
    kind === "access" &&
    group.visibility === "private" &&
    pendingForm?.get("visibility") === "public";

  return (
    <section className="px-4 py-2 sm:p-5">
      <div className="flex items-start gap-3">
        <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
          <Icon aria-hidden="true" className="size-4.5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="font-medium">{meta.title}</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {meta.description}
              </p>
            </div>
            {!editing ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={`${meta.title} 변경`}
                disabled={pending}
                onClick={onEdit}
              >
                변경
              </Button>
            ) : null}
          </div>

          {editing ? (
            <fetcher.Form
              method="post"
              className="mt-4 space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                setPendingForm(new FormData(event.currentTarget));
              }}
            >
              <SettingsHidden group={group} omit={kind} />
              {kind === "access" ? (
                <AccessFields group={group} />
              ) : kind === "posting" ? (
                <Field orientation="horizontal">
                  <Checkbox
                    id="staff-only-posting"
                    name="postingPolicy"
                    value="staff"
                    defaultChecked={group.posting_policy === "staff"}
                  />
                  <FieldContent>
                    <FieldLabel htmlFor="staff-only-posting">
                      운영진만 게시 가능
                    </FieldLabel>
                    <FieldDescription>
                      소유자·관리자·매니저만 게시물을 작성할 수 있습니다.
                    </FieldDescription>
                  </FieldContent>
                </Field>
              ) : (
                <NativeSelect
                  name={SELECT_POLICY[kind].name}
                  defaultValue={currentSelectValue(group, kind)}
                  aria-label={SELECT_POLICY[kind].title}
                  className="w-full [&_[data-slot=native-select]]:h-10 [&_[data-slot=native-select]]:rounded-lg"
                >
                  {SELECT_POLICY[kind].options.map(([value, label]) => (
                    <NativeSelectOption key={value} value={value}>
                      {label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              )}
              {note ? <PolicyNote>{note}</PolicyNote> : null}
              <FormActions pending={pending} cancel={onCancel} />
            </fetcher.Form>
          ) : (
            <PolicySummary group={group} kind={kind} />
          )}
          <ActionStatus data={fetcher.data} />
        </div>
      </div>
      {pendingForm ? (
        <ConfirmDialog
          title={`${meta.title} 저장`}
          description={
            goesPublic
              ? "그룹을 공개하면 다시 비공개로 변경할 수 없습니다. 선택한 공개 범위와 가입 방식을 저장할까요?"
              : `선택한 ${meta.title} 정책을 저장할까요?`
          }
          confirmLabel="저장"
          pending={pending}
          onCancel={() => setPendingForm(null)}
          onConfirm={() => {
            submitted.current = true;
            void fetcher.submit(pendingForm, { method: "post" });
            setPendingForm(null);
          }}
        />
      ) : null}
    </section>
  );
}

function PolicyNote({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-lg bg-muted px-3 py-2 text-xs leading-5 text-muted-foreground">
      {children}
    </p>
  );
}

function PolicySummary({
  group,
  kind,
}: {
  group: GroupDetail;
  kind: PolicyKind;
}) {
  let label: string;
  let detail: string;
  if (kind === "access") {
    const visibility = group.visibility ?? "private";
    const joinMethod = group.join_method ?? "approval";
    label = `${getGroupVisibilityLabel(visibility)} · ${getGroupJoinMethodLabel(joinMethod)}`;
    detail =
      visibility === "public"
        ? `공개 대상: ${formatGroupProfileTypes(group.audience_profile_types ?? [])}`
        : "그룹 찾기에 나오지 않습니다. 그룹 링크를 받은 사람이 가입을 요청합니다.";
  } else {
    const value = currentSelectValue(group, kind);
    const option = SELECT_POLICY[kind].options.find(
      ([candidate]) => candidate === value,
    );
    label = option?.[1] ?? "";
    detail = option?.[2] ?? "";
  }

  return (
    <div className="mt-3 rounded-lg bg-muted/60 px-3 py-2.5">
      <p className="text-sm font-medium">{label}</p>
      <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{detail}</p>
    </div>
  );
}

/**
 * 공개 여부·가입 방식·공개 대상을 함께 고친다. 공개한 그룹은 비공개로 돌아갈 수 없고, 비공개 그룹은
 * 승인 가입만 쓴다(§7.5). 서버가 거절할 조합은 선택지에서 뺀다. 공식 그룹을 비공식으로 전환할 때는
 * 비공개 및 승인 가입에서 시작한다(§7.21).
 */
export function AccessFields({
  group,
}: {
  group: Pick<
    GroupDetail,
    "visibility" | "join_method" | "audience_profile_types"
  >;
}) {
  const [visibility, setVisibility] = useState<GroupVisibility>(
    group.visibility ?? "private",
  );
  const [joinMethod, setJoinMethod] = useState<GroupJoinMethod>(
    group.join_method ?? "approval",
  );
  const visibilityOptions: GroupVisibility[] =
    group.visibility === "public" ? ["public"] : ["private", "public"];
  const joinMethodOptions: GroupJoinMethod[] =
    visibility === "private" ? ["approval"] : ["open", "approval"];
  const audience = group.audience_profile_types ?? DEFAULT_AUDIENCE;

  return (
    <>
      <Field>
        <FieldLabel htmlFor="group-visibility">공개 여부</FieldLabel>
        <NativeSelect
          id="group-visibility"
          name="visibility"
          value={visibility}
          onChange={(event) => {
            const next = event.target.value as GroupVisibility;
            setVisibility(next);
            if (next === "private") setJoinMethod("approval");
          }}
          className="w-full [&_[data-slot=native-select]]:h-10 [&_[data-slot=native-select]]:rounded-lg"
        >
          {visibilityOptions.map((value) => (
            <NativeSelectOption key={value} value={value}>
              {getGroupVisibilityLabel(value)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Field>
      <Field>
        <FieldLabel htmlFor="group-join-method">가입 방식</FieldLabel>
        <NativeSelect
          id="group-join-method"
          name="joinMethod"
          value={joinMethod}
          onChange={(event) =>
            setJoinMethod(event.target.value as GroupJoinMethod)
          }
          className="w-full [&_[data-slot=native-select]]:h-10 [&_[data-slot=native-select]]:rounded-lg"
        >
          {joinMethodOptions.map((value) => (
            <NativeSelectOption key={value} value={value}>
              {getGroupJoinMethodLabel(value)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <FieldDescription>
          {JOIN_METHOD_DESCRIPTIONS[joinMethod]}
        </FieldDescription>
      </Field>
      {visibility === "public" ? (
        <ProfileTypeCheckboxes
          legend="공개 대상"
          description="그룹 찾기에 보여 주고 가입할 수 있게 할 사용자 유형입니다. 줄여도 이미 가입한 멤버는 그대로입니다."
          name="audienceProfileTypes"
          defaultValue={audience}
          idPrefix="group-audience"
        />
      ) : null}
      {group.visibility !== "public" && visibility === "public" ? (
        <PolicyNote>
          그룹을 공개하면 다시 비공개로 변경할 수 없습니다.
        </PolicyNote>
      ) : null}
    </>
  );
}

/** 사용자 유형 체크박스 묶음. 공개 대상과 공식 그룹 가입 대상이 함께 쓴다. */
export function ProfileTypeCheckboxes({
  legend,
  description,
  name,
  defaultValue,
  idPrefix,
  error,
}: {
  legend: string;
  description?: string;
  name: string;
  defaultValue: readonly GroupProfileType[];
  idPrefix: string;
  error?: string;
}) {
  return (
    <FieldSet data-invalid={Boolean(error) || undefined}>
      <FieldLegend variant="label">{legend}</FieldLegend>
      {description ? <FieldDescription>{description}</FieldDescription> : null}
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {GROUP_PROFILE_TYPES.map((type) => (
          <Field key={type} orientation="horizontal" className="w-auto">
            <Checkbox
              id={`${idPrefix}-${type}`}
              name={name}
              value={type}
              defaultChecked={defaultValue.includes(type)}
              aria-invalid={Boolean(error) || undefined}
            />
            <FieldLabel htmlFor={`${idPrefix}-${type}`} className="font-normal">
              {getGroupInviteProfileTypeLabel(type)}
            </FieldLabel>
          </Field>
        ))}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </FieldSet>
  );
}

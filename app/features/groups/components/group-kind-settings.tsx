import { useEffect, useRef, useState } from "react";
import { useFetcher } from "react-router";

import { GroupConfirmDialog } from "~/features/groups/components/group-confirm-dialog";
import {
  describeChange,
  EligibilityFields,
} from "~/features/groups/components/group-eligibility-settings";
import { AccessFields } from "~/features/groups/components/group-policy-settings";
import { FormActions } from "~/features/groups/components/group-settings-form";
import { previewOfficialGroupEligibility } from "~/features/groups/data/queries";
import {
  formatOfficialGroupEligibility,
  getGroupErrorMessage,
} from "~/features/groups/model/format";
import type {
  GroupDetail,
  OfficialGroupEligibilityChange,
  OfficialGroupEligibilityValues,
  UnofficialGroupAccessValues,
} from "~/features/groups/model/types";
import {
  readOfficialEligibilityForm,
  readUnofficialAccessForm,
} from "~/features/groups/model/validation";
import { Button } from "~/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/shared/ui/card";
import { Spinner } from "~/shared/ui/spinner";

type PendingConversion =
  | {
      kind: "official";
      step: "target" | "impact";
      values: OfficialGroupEligibilityValues;
      change: OfficialGroupEligibilityChange;
    }
  | { kind: "unofficial"; values: UnofficialGroupAccessValues };

/**
 * 그룹 종류 전환(§7.21). 공식 전환은 그 그룹의 소유자·관리자인 교사가 아닌 앱 관리자, 비공식 전환은 앱 관리자에게만
 * 보인다. 공식 전환은 공식 그룹 생성처럼 두 번 확인받는다.
 */
export function KindSettings({
  group,
  isAppAdmin,
  canCreateOfficial,
}: {
  group: GroupDetail;
  isAppAdmin: boolean;
  /** 교사가 아닌 앱 관리자. 공식 전환은 공식 그룹 생성과 같은 권한이다(§7.1). */
  canCreateOfficial: boolean;
}) {
  const fetcher = useFetcher<{ error?: string; ok?: boolean }>();
  const [editing, setEditing] = useState(false);
  const [inputError, setInputError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [pending, setPending] = useState<PendingConversion | null>(null);
  const submitted = useRef(false);
  const saving = fetcher.state !== "idle";

  useEffect(() => {
    if (fetcher.state !== "idle" || !submitted.current) return;
    submitted.current = false;
    if (fetcher.data?.ok) queueMicrotask(() => setEditing(false));
  }, [fetcher.data, fetcher.state]);

  const toOfficial = group.kind === "unofficial";
  const canConvert = toOfficial
    ? canCreateOfficial &&
      (group.member_role === "owner" || group.member_role === "admin")
    : isAppAdmin;
  if (!canConvert) return null;

  const target = toOfficial ? "공식 그룹" : "비공식 그룹";

  function close() {
    setEditing(false);
    setInputError(null);
  }

  function submit(conversion: PendingConversion) {
    const formData = new FormData();
    formData.set("groupId", group.group_id);
    if (conversion.kind === "official") {
      const { values } = conversion;
      formData.set("intent", "convert-to-official");
      formData.set("eligibility", values.eligibility);
      for (const type of values.profileTypes) {
        formData.append("eligibleProfileTypes", type);
      }
      formData.set("eligibleCohorts", values.cohorts.join(","));
    } else {
      const { values } = conversion;
      formData.set("intent", "convert-to-unofficial");
      formData.set("visibility", values.visibility);
      formData.set("joinMethod", values.joinMethod);
      for (const type of values.audienceProfileTypes ?? []) {
        formData.append("audienceProfileTypes", type);
      }
    }
    submitted.current = true;
    void fetcher.submit(formData, { method: "post" });
    setPending(null);
  }

  return (
    <Card className="rounded-none border-x-0 border-destructive/40 md:rounded-xl md:border">
      <CardHeader className="border-b border-destructive/40">
        <CardTitle>그룹 종류</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-muted-foreground">
            {toOfficial
              ? "공식 그룹은 가입 대상에 속한 사용자가 자동으로 가입하고, 멤버가 직접 나갈 수 없습니다."
              : "비공식 그룹이 되면 멤버와 역할은 그대로 남고, 멤버가 그룹을 나갈 수 있습니다."}
          </p>
          {editing ? null : (
            <Button
              type="button"
              variant="outline"
              className="shrink-0"
              disabled={saving}
              onClick={() => setEditing(true)}
            >
              {target}으로 전환
            </Button>
          )}
        </div>

        {editing ? (
          <form
            className="mt-4 space-y-4"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              const formData = new FormData(event.currentTarget);
              if (!toOfficial) {
                const access = readUnofficialAccessForm(formData);
                if ("error" in access) {
                  setInputError(access.error);
                  return;
                }
                setInputError(null);
                setPending({ kind: "unofficial", values: access.values });
                return;
              }
              const eligibility = readOfficialEligibilityForm(formData);
              if ("error" in eligibility) {
                setInputError(eligibility.error);
                return;
              }
              setInputError(null);
              const { values } = eligibility;
              setPreviewing(true);
              previewOfficialGroupEligibility(group.group_id, values)
                .then((change) =>
                  setPending({
                    kind: "official",
                    step: "target",
                    values,
                    change,
                  }),
                )
                .catch((error: unknown) =>
                  setInputError(getGroupErrorMessage(error)),
                )
                .finally(() => setPreviewing(false));
            }}
          >
            {toOfficial ? (
              <EligibilityFields group={group} />
            ) : (
              <AccessFields group={group} />
            )}
            {inputError ? (
              <p role="alert" className="text-sm text-destructive">
                {inputError}
              </p>
            ) : null}
            {previewing ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner aria-hidden />
                바뀔 인원을 확인하는 중입니다.
              </p>
            ) : null}
            <FormActions pending={saving || previewing} cancel={close} />
          </form>
        ) : null}

        {fetcher.data?.error ? (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {fetcher.data.error}
          </p>
        ) : null}
      </CardContent>

      {pending?.kind === "official" ? (
        <GroupConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setPending(null);
          }}
          title={`‘${group.name}’ 그룹을 공식 그룹으로 전환할까요?`}
          description={
            pending.step === "target"
              ? `가입 대상: ${formatOfficialGroupEligibility({
                  eligibility: pending.values.eligibility,
                  eligible_profile_types: pending.values.profileTypes,
                  eligible_cohorts: pending.values.cohorts,
                })}`
              : `${describeChange(pending.change)} 공식 그룹은 앱 관리자만 삭제할 수 있고, 멤버는 그룹을 나갈 수 없게 됩니다. 초대 링크는 끊기고 대기 중인 가입 요청은 정리됩니다.`
          }
          confirmLabel={
            pending.step === "target" ? "다음" : "공식 그룹으로 전환"
          }
          pending={saving}
          onConfirm={() => {
            if (pending.step === "target") {
              setPending({ ...pending, step: "impact" });
            } else submit(pending);
          }}
        />
      ) : null}

      {pending?.kind === "unofficial" ? (
        <GroupConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setPending(null);
          }}
          title={`‘${group.name}’ 그룹을 비공식 그룹으로 전환할까요?`}
          description={
            pending.values.visibility === "public"
              ? "멤버와 역할은 그대로 남습니다. 공개한 그룹은 다시 비공개로 바꿀 수 없습니다."
              : "멤버와 역할은 그대로 남습니다. 가입 대상은 없어집니다."
          }
          confirmLabel="비공식 그룹으로 전환"
          pending={saving}
          onConfirm={() => submit(pending)}
        />
      ) : null}
    </Card>
  );
}

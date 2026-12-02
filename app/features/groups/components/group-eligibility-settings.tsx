import { UsersRoundIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useFetcher } from "react-router";

import { ProfileTypeCheckboxes } from "~/features/groups/components/group-policy-settings";
import {
  ActionStatus,
  FormActions,
} from "~/features/groups/components/group-settings-form";
import { previewOfficialGroupEligibility } from "~/features/groups/data/mutations";
import {
  formatOfficialGroupEligibility,
  getGroupErrorMessage,
} from "~/features/groups/model/format";
import type {
  GroupDetail,
  GroupEligibility,
  OfficialGroupEligibilityChange,
  OfficialGroupEligibilityValues,
} from "~/features/groups/model/types";
import {
  parseCohortList,
  readProfileTypes,
} from "~/features/groups/model/validation";
import { ConfirmDialog } from "~/shared/components/confirm-dialog";
import { Button } from "~/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/shared/ui/card";
import { Field, FieldDescription, FieldLabel } from "~/shared/ui/field";
import { NativeSelect, NativeSelectOption } from "~/shared/ui/native-select";
import { Spinner } from "~/shared/ui/spinner";
import { TextField } from "~/shared/ui/text-field";

const ELIGIBILITY_OPTIONS: readonly [GroupEligibility, string][] = [
  ["everyone", "전체"],
  ["profile_types", "사용자 유형"],
  ["cohorts", "기수"],
];

function formText(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value : "";
}

function describeChange({
  addedCount,
  removedCount,
}: OfficialGroupEligibilityChange): string {
  if (addedCount > 0 && removedCount > 0) {
    return `${addedCount.toLocaleString("ko-KR")}명이 새로 가입하고 ${removedCount.toLocaleString("ko-KR")}명이 그룹에서 빠집니다.`;
  }
  if (addedCount > 0) {
    return `${addedCount.toLocaleString("ko-KR")}명이 새로 가입합니다.`;
  }
  if (removedCount > 0) {
    return `${removedCount.toLocaleString("ko-KR")}명이 그룹에서 빠집니다.`;
  }
  return "가입 대상이 바뀌어도 멤버는 그대로입니다.";
}

/**
 * 공식 그룹 가입 대상(§7.1). 운영진에게는 지금 대상을 보여 주고, 바꾸기는 앱 관리자만 한다(§7.14).
 * 저장하기 전에 자동 가입·제거될 인원을 서버에서 세어 확인받는다.
 */
export function EligibilitySettings({
  group,
  canEdit,
}: {
  group: GroupDetail;
  canEdit: boolean;
}) {
  const fetcher = useFetcher<{ error?: string; ok?: boolean }>();
  const [editing, setEditing] = useState(false);
  const [eligibility, setEligibility] = useState<GroupEligibility>(
    group.eligibility ?? "profile_types",
  );
  const [inputError, setInputError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [pending, setPending] = useState<{
    values: OfficialGroupEligibilityValues;
    change: OfficialGroupEligibilityChange;
  } | null>(null);
  const submitted = useRef(false);
  const saving = fetcher.state !== "idle";

  useEffect(() => {
    if (fetcher.state !== "idle" || !submitted.current) return;
    submitted.current = false;
    if (fetcher.data?.ok) queueMicrotask(() => setEditing(false));
  }, [fetcher.data, fetcher.state]);

  const readValues = (
    form: HTMLFormElement,
  ): OfficialGroupEligibilityValues | null => {
    const formData = new FormData(form);
    const profileTypes =
      eligibility === "profile_types"
        ? readProfileTypes(formData, "eligibleProfileTypes")
        : [];
    const cohorts =
      eligibility === "cohorts"
        ? parseCohortList(formText(formData, "eligibleCohorts"))
        : [];
    if (eligibility === "profile_types" && profileTypes.length === 0) {
      setInputError("사용자 유형을 하나 이상 선택해 주세요.");
      return null;
    }
    if (cohorts === null) {
      setInputError("기수는 1부터 100 사이의 숫자로 입력해 주세요.");
      return null;
    }
    if (eligibility === "cohorts" && cohorts.length === 0) {
      setInputError("기수를 하나 이상 입력해 주세요.");
      return null;
    }
    setInputError(null);
    return { eligibility, profileTypes, cohorts };
  };

  return (
    <Card className="rounded-none border-x-0 md:rounded-xl md:border">
      <CardHeader className="border-b">
        <CardTitle>가입 대상</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex items-start gap-3">
          <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
            <UsersRoundIcon aria-hidden="true" className="size-4.5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-medium">
                  가입 대상: {formatOfficialGroupEligibility(group)}
                </p>
                <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
                  가입 대상에 속한 사용자는 자동으로 가입하고, 벗어나면 그룹에서
                  빠집니다. 소유자는 대상 밖이어도 남습니다.
                </p>
              </div>
              {canEdit && !editing ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label="가입 대상 변경"
                  onClick={() => setEditing(true)}
                >
                  변경
                </Button>
              ) : null}
            </div>

            {editing ? (
              <form
                className="mt-4 space-y-4"
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  const values = readValues(event.currentTarget);
                  if (!values) return;
                  setPreviewing(true);
                  previewOfficialGroupEligibility(group.group_id, values)
                    .then((change) => setPending({ values, change }))
                    .catch((error: unknown) =>
                      setInputError(getGroupErrorMessage(error)),
                    )
                    .finally(() => setPreviewing(false));
                }}
              >
                <Field>
                  <FieldLabel htmlFor="group-eligibility">가입 대상</FieldLabel>
                  <NativeSelect
                    id="group-eligibility"
                    value={eligibility}
                    onChange={(event) =>
                      setEligibility(event.target.value as GroupEligibility)
                    }
                    className="w-full [&_[data-slot=native-select]]:h-10 [&_[data-slot=native-select]]:rounded-lg"
                  >
                    {ELIGIBILITY_OPTIONS.map(([value, label]) => (
                      <NativeSelectOption key={value} value={value}>
                        {label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
                {eligibility === "profile_types" ? (
                  <ProfileTypeCheckboxes
                    legend="사용자 유형"
                    name="eligibleProfileTypes"
                    defaultValue={group.eligible_profile_types ?? ["student"]}
                    idPrefix="group-eligible-type"
                  />
                ) : eligibility === "cohorts" ? (
                  <Field>
                    <FieldLabel htmlFor="group-eligible-cohorts">
                      기수
                    </FieldLabel>
                    <TextField
                      id="group-eligible-cohorts"
                      name="eligibleCohorts"
                      defaultValue={(group.eligible_cohorts ?? []).join(", ")}
                      placeholder="예: 29, 30"
                      autoComplete="off"
                    />
                    <FieldDescription>
                      쉼표나 띄어쓰기로 여러 기수를 입력합니다. 복학생은 원래
                      기수와 함께 생활하는 기수에 모두 속합니다.
                    </FieldDescription>
                  </Field>
                ) : null}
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
                <FormActions
                  pending={saving || previewing}
                  cancel={() => {
                    setEditing(false);
                    setInputError(null);
                    setEligibility(group.eligibility ?? "profile_types");
                  }}
                />
              </form>
            ) : null}
            <ActionStatus data={fetcher.data} />
          </div>
        </div>
      </CardContent>
      {pending ? (
        <ConfirmDialog
          title="가입 대상 저장"
          description={`${describeChange(pending.change)} 저장할까요?`}
          confirmLabel="저장"
          pending={saving}
          onCancel={() => setPending(null)}
          onConfirm={() => {
            const { values } = pending;
            const formData = new FormData();
            formData.set("intent", "update-eligibility");
            formData.set("groupId", group.group_id);
            formData.set("eligibility", values.eligibility);
            for (const type of values.profileTypes) {
              formData.append("eligibleProfileTypes", type);
            }
            formData.set("eligibleCohorts", values.cohorts.join(","));
            submitted.current = true;
            void fetcher.submit(formData, { method: "post" });
            setPending(null);
          }}
        />
      ) : null}
    </Card>
  );
}

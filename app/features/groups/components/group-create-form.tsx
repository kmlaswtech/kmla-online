import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useRef, useState } from "react";
import { Form, Link } from "react-router";

import { useBackLinkClick } from "~/features/app-shell";
import { GroupConfirmDialog } from "~/features/groups/components/group-confirm-dialog";
import { ProfileTypeCheckboxes } from "~/features/groups/components/group-policy-settings";
import { previewOfficialGroupEligibility } from "~/features/groups/data/mutations";
import {
  formatOfficialGroupEligibility,
  getGroupJoinMethodLabel,
  getGroupKindLabel,
  getGroupVisibilityLabel,
} from "~/features/groups/model/format";
import type {
  CreateGroupErrors,
  CreateGroupValues,
  GroupEligibility,
  GroupJoinMethod,
  GroupKind,
  GroupVisibility,
} from "~/features/groups/model/types";
import {
  canUseCustomGroupSlug,
  parseCohortList,
  readCreateGroupForm,
} from "~/features/groups/model/validation";
import { cn } from "~/shared/lib/utils";
import { Button } from "~/shared/ui/button";
import { Card, CardContent } from "~/shared/ui/card";
import { Checkbox } from "~/shared/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "~/shared/ui/field";
import { Input } from "~/shared/ui/input";
import { NativeSelect, NativeSelectOption } from "~/shared/ui/native-select";
import { TextField } from "~/shared/ui/text-field";
import { Spinner } from "~/shared/ui/spinner";
import { Textarea } from "~/shared/ui/textarea";

const DEFAULT_VALUES: CreateGroupValues = {
  kind: "unofficial",
  name: "",
  description: "",
  slug: "",
  visibility: "private",
  joinMethod: "approval",
  audienceProfileTypes: ["student", "alumni"],
  eligibility: "profile_types",
  eligibleProfileTypes: ["student"],
  eligibleCohorts: "",
  defaultNotificationLevel: "all",
  identityPolicy: "optional_anonymous",
  postingPolicy: "members",
  hideStaffRoles: false,
};

export function GroupCreateForm({
  canCreateOfficial,
  values = DEFAULT_VALUES,
  errors = {},
  pending,
}: {
  canCreateOfficial: boolean;
  values?: CreateGroupValues;
  errors?: CreateGroupErrors;
  pending: boolean;
}) {
  const onBackClick = useBackLinkClick("/groups");
  const [kind, setKind] = useState<GroupKind>(values.kind);
  const [visibility, setVisibility] = useState<GroupVisibility>(
    values.visibility,
  );
  const [joinMethod, setJoinMethod] = useState<GroupJoinMethod>(
    values.joinMethod,
  );
  const [eligibility, setEligibility] = useState<GroupEligibility>(
    values.eligibility,
  );
  // 공식 그룹과 공개 그룹만 주소를 직접 정한다. 비공개 그룹의 임의 주소는 그룹 링크의 열쇠이기도 하다.
  const customSlugAllowed = canUseCustomGroupSlug(kind, visibility);
  // 주소는 거의 모든 그룹이 임의 주소로 두는 선택 항목이다. 접어 두면 폼을 위에서
  // 아래로 읽는 사람이 굳이 판단하지 않고 지나간다. 값이나 오류가 있으면 펴 둔다.
  const [slugOpen, setSlugOpen] = useState(
    Boolean(values.slug) || Boolean(errors.slug),
  );
  const formRef = useRef<HTMLFormElement>(null);
  const confirmedRef = useRef(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [officialConfirmOpen, setOfficialConfirmOpen] = useState(false);
  const [officialTarget, setOfficialTarget] = useState<{
    label: string;
    count: number | null;
  } | null>(null);
  const [previewPending, setPreviewPending] = useState(false);
  const [confirmName, setConfirmName] = useState("");

  /**
   * 확인 dialog를 거치지 않은 제출은 막고 dialog를 연다. 브라우저 기본 검증이
   * submit 이벤트보다 먼저 돌기 때문에, 필수 입력이 비어 있으면 dialog가 열리지 않는다.
   */
  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    if (confirmedRef.current) {
      confirmedRef.current = false;
      return;
    }

    event.preventDefault();
    const name = new FormData(event.currentTarget).get("name");
    setConfirmName(typeof name === "string" ? name.trim() : "");
    setConfirmOpen(true);
  }

  /**
   * 공식 그룹은 가입 대상의 자동 가입 인원을 세어 한 번 더 확인받는다(§7.7). 기수를 잘못 적었으면
   * 셀 수 없으니 그대로 제출해 서버 검증이 입력란에 오류를 붙이게 한다.
   */
  function confirmCreate() {
    setConfirmOpen(false);
    if (kind !== "official" || !formRef.current) {
      submitCreate();
      return;
    }

    const form = readCreateGroupForm(new FormData(formRef.current));
    const cohorts = parseCohortList(form.eligibleCohorts);
    if (
      cohorts === null ||
      (form.eligibility === "cohorts" && cohorts.length === 0) ||
      (form.eligibility === "profile_types" &&
        form.eligibleProfileTypes.length === 0)
    ) {
      submitCreate();
      return;
    }
    const target = {
      eligibility: form.eligibility,
      profileTypes:
        form.eligibility === "profile_types" ? form.eligibleProfileTypes : [],
      cohorts: form.eligibility === "cohorts" ? cohorts : [],
    };
    const label = formatOfficialGroupEligibility({
      eligibility: target.eligibility,
      eligible_profile_types: target.profileTypes,
      eligible_cohorts: target.cohorts,
    });
    setPreviewPending(true);
    previewOfficialGroupEligibility(null, target)
      .then(({ addedCount }) => setOfficialTarget({ label, count: addedCount }))
      // 인원을 세지 못해도 만들 수는 있다. 확인 문구에서 인원만 뺀다.
      .catch(() => setOfficialTarget({ label, count: null }))
      .finally(() => {
        setPreviewPending(false);
        setOfficialConfirmOpen(true);
      });
  }

  function submitCreate() {
    confirmedRef.current = true;
    formRef.current?.requestSubmit();
  }

  function changeVisibility(next: GroupVisibility) {
    setVisibility(next);
    // 비공개 그룹에는 자유 가입이 없다(§7.5).
    if (next === "private") setJoinMethod("approval");
  }

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 pb-3 md:py-0">
      <div className="hidden flex-col gap-2 md:flex">
        <Link
          to="/groups"
          onClick={onBackClick}
          className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ChevronLeftIcon aria-hidden className="size-4" />
          그룹
        </Link>
        <h1 className="text-2xl font-semibold">그룹 만들기</h1>
      </div>

      {/* 만든 뒤 뒤로가기로 이 화면이 다시 열리지 않게 새 그룹이 이 자리를 차지한다. */}
      <Form
        ref={formRef}
        method="post"
        replace
        className="flex flex-col gap-4"
        onSubmit={handleSubmit}
      >
        {canCreateOfficial ? (
          <SectionCard>
            <FieldSet>
              <FieldLegend>종류</FieldLegend>
              <Field data-invalid={Boolean(errors.kind)}>
                <FieldLabel htmlFor="group-kind">그룹 종류</FieldLabel>
                <NativeSelect
                  id="group-kind"
                  name="kind"
                  value={kind}
                  onChange={(event) => setKind(event.target.value as GroupKind)}
                  disabled={pending}
                  aria-invalid={Boolean(errors.kind)}
                >
                  <NativeSelectOption value="unofficial">
                    비공식 그룹
                  </NativeSelectOption>
                  <NativeSelectOption value="official">
                    공식 그룹
                  </NativeSelectOption>
                </NativeSelect>
                <FieldDescription>
                  공식 그룹은 가입 대상이 자동으로 가입하고 나갈 수 없습니다.
                </FieldDescription>
                <FieldError>{errors.kind}</FieldError>
              </Field>
            </FieldSet>
          </SectionCard>
        ) : (
          <input type="hidden" name="kind" value="unofficial" />
        )}

        <SectionCard>
          <FieldSet>
            <FieldLegend>기본 정보</FieldLegend>
            <FieldGroup>
              <Field data-invalid={Boolean(errors.name)}>
                <FieldLabel htmlFor="group-name">그룹 이름</FieldLabel>
                <TextField
                  id="group-name"
                  name="name"
                  defaultValue={values.name}
                  maxLength={50}
                  required
                  disabled={pending}
                  aria-invalid={Boolean(errors.name)}
                  placeholder="예: 30기 사진 동아리"
                  autoComplete="off"
                />
                <FieldError>{errors.name}</FieldError>
              </Field>

              <Field data-invalid={Boolean(errors.description)}>
                <FieldLabel htmlFor="group-description">그룹 설명</FieldLabel>
                <Textarea
                  id="group-description"
                  name="description"
                  defaultValue={values.description}
                  maxLength={2000}
                  rows={4}
                  disabled={pending}
                  aria-invalid={Boolean(errors.description)}
                  placeholder="이 그룹이 무엇을 하는 곳인지 적어주세요."
                  autoComplete="off"
                />
                <FieldError>{errors.description}</FieldError>
              </Field>
            </FieldGroup>
          </FieldSet>
        </SectionCard>

        <SectionCard>
          <FieldSet>
            <FieldLegend>참여 방식</FieldLegend>
            <FieldGroup>
              {kind === "official" ? (
                <>
                  <Field data-invalid={Boolean(errors.eligibility)}>
                    <FieldLabel htmlFor="group-eligibility">
                      가입 대상
                    </FieldLabel>
                    <NativeSelect
                      id="group-eligibility"
                      name="eligibility"
                      value={eligibility}
                      onChange={(event) =>
                        setEligibility(event.target.value as GroupEligibility)
                      }
                      disabled={pending}
                      aria-invalid={Boolean(errors.eligibility)}
                    >
                      <NativeSelectOption value="everyone">
                        전체
                      </NativeSelectOption>
                      <NativeSelectOption value="profile_types">
                        사용자 유형
                      </NativeSelectOption>
                      <NativeSelectOption value="cohorts">
                        기수
                      </NativeSelectOption>
                    </NativeSelect>
                    <FieldDescription>
                      가입 대상은 자동으로 가입하고, 대상에서 벗어나면 그룹에서
                      빠집니다.
                    </FieldDescription>
                    <FieldError>{errors.eligibility}</FieldError>
                  </Field>
                  {eligibility === "profile_types" ? (
                    <ProfileTypeCheckboxes
                      legend="사용자 유형"
                      name="eligibleProfileTypes"
                      defaultValue={values.eligibleProfileTypes}
                      idPrefix="create-eligible-type"
                      error={errors.eligibleProfileTypes}
                    />
                  ) : eligibility === "cohorts" ? (
                    <Field data-invalid={Boolean(errors.eligibleCohorts)}>
                      <FieldLabel htmlFor="group-eligible-cohorts">
                        기수
                      </FieldLabel>
                      <TextField
                        id="group-eligible-cohorts"
                        name="eligibleCohorts"
                        defaultValue={values.eligibleCohorts}
                        placeholder="예: 29, 30"
                        disabled={pending}
                        aria-invalid={Boolean(errors.eligibleCohorts)}
                        autoComplete="off"
                      />
                      <FieldDescription>
                        쉼표나 띄어쓰기로 여러 기수를 입력합니다. 복학생은 원래
                        기수와 함께 생활하는 기수에 모두 속합니다.
                      </FieldDescription>
                      <FieldError>{errors.eligibleCohorts}</FieldError>
                    </Field>
                  ) : null}
                </>
              ) : (
                <>
                  <Field data-invalid={Boolean(errors.visibility)}>
                    <FieldLabel htmlFor="group-visibility">
                      공개 여부
                    </FieldLabel>
                    <NativeSelect
                      id="group-visibility"
                      name="visibility"
                      value={visibility}
                      onChange={(event) =>
                        changeVisibility(event.target.value as GroupVisibility)
                      }
                      disabled={pending}
                      aria-invalid={Boolean(errors.visibility)}
                    >
                      <NativeSelectOption value="private">
                        비공개
                      </NativeSelectOption>
                      <NativeSelectOption value="public">
                        공개
                      </NativeSelectOption>
                    </NativeSelect>
                    <FieldDescription>
                      {visibility === "public"
                        ? "공개 대상의 그룹 찾기에 보입니다. 공개한 그룹은 비공개로 바꿀 수 없습니다."
                        : "그룹 찾기에 나오지 않습니다. 그룹 링크를 받은 사람이 가입을 요청합니다."}
                    </FieldDescription>
                    <FieldError>{errors.visibility}</FieldError>
                  </Field>
                  <Field data-invalid={Boolean(errors.joinMethod)}>
                    <FieldLabel htmlFor="group-join-method">
                      가입 방식
                    </FieldLabel>
                    <NativeSelect
                      id="group-join-method"
                      name="joinMethod"
                      value={joinMethod}
                      onChange={(event) =>
                        setJoinMethod(event.target.value as GroupJoinMethod)
                      }
                      disabled={pending}
                      aria-invalid={Boolean(errors.joinMethod)}
                    >
                      {visibility === "public" ? (
                        <NativeSelectOption value="open">
                          자유 가입
                        </NativeSelectOption>
                      ) : null}
                      <NativeSelectOption value="approval">
                        승인 가입
                      </NativeSelectOption>
                    </NativeSelect>
                    <FieldDescription>
                      초대 링크를 받은 사람은 가입 방식과 관계없이 바로
                      가입합니다.
                    </FieldDescription>
                    <FieldError>{errors.joinMethod}</FieldError>
                  </Field>
                  {visibility === "public" ? (
                    <ProfileTypeCheckboxes
                      legend="공개 대상"
                      description="그룹 찾기에 보여 주고 가입할 수 있게 할 사용자 유형입니다."
                      name="audienceProfileTypes"
                      defaultValue={values.audienceProfileTypes}
                      idPrefix="create-audience"
                      error={errors.audienceProfileTypes}
                    />
                  ) : null}
                </>
              )}

              {customSlugAllowed ? (
                <div className="flex flex-col gap-4">
                  <button
                    type="button"
                    id="group-slug-toggle"
                    className="flex w-fit items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
                    aria-expanded={slugOpen}
                    aria-controls="group-slug-panel"
                    onClick={() => setSlugOpen((open) => !open)}
                  >
                    <ChevronRightIcon
                      aria-hidden
                      className={cn(
                        "size-4 transition-transform duration-150 motion-reduce:transition-none",
                        slugOpen && "rotate-90",
                      )}
                    />
                    그룹 주소 직접 정하기 (선택)
                  </button>

                  {slugOpen ? (
                    <Field
                      id="group-slug-panel"
                      aria-labelledby="group-slug-toggle"
                      data-invalid={Boolean(errors.slug)}
                    >
                      <FieldLabel htmlFor="group-slug">그룹 주소</FieldLabel>
                      <div className="flex items-center gap-1">
                        <span className="shrink-0 text-sm text-muted-foreground">
                          /groups/
                        </span>
                        <Input
                          id="group-slug"
                          name="slug"
                          type="text"
                          defaultValue={values.slug}
                          minLength={4}
                          maxLength={15}
                          pattern="[a-z0-9][a-z0-9\-]{2,13}[a-z0-9]"
                          placeholder="makers-lab"
                          disabled={pending}
                          aria-invalid={Boolean(errors.slug)}
                          autoComplete="off"
                          spellCheck={false}
                        />
                      </div>
                      <FieldDescription>
                        비워 두면 임의 주소를 만듭니다. 영문 소문자, 숫자,
                        하이픈으로 4~15자입니다.
                      </FieldDescription>
                      <FieldError>{errors.slug}</FieldError>
                    </Field>
                  ) : null}
                </div>
              ) : (
                <p className="rounded-lg bg-muted px-4 py-3 text-sm text-muted-foreground">
                  비공개 그룹은 임의 주소를 사용합니다.
                </p>
              )}
            </FieldGroup>
          </FieldSet>
        </SectionCard>

        <SectionCard>
          <FieldSet>
            <FieldLegend>활동 정책</FieldLegend>
            <FieldGroup className="grid gap-5 sm:grid-cols-2">
              <Field
                className="sm:col-span-2"
                data-invalid={Boolean(errors.defaultNotificationLevel)}
              >
                <FieldLabel htmlFor="default-notification-level">
                  알림 기본값
                </FieldLabel>
                <NativeSelect
                  id="default-notification-level"
                  name="defaultNotificationLevel"
                  defaultValue={values.defaultNotificationLevel}
                  disabled={pending}
                  aria-invalid={Boolean(errors.defaultNotificationLevel)}
                >
                  <NativeSelectOption value="all">전체</NativeSelectOption>
                  <NativeSelectOption value="direct">
                    직접 관련
                  </NativeSelectOption>
                </NativeSelect>
                <FieldDescription>
                  새로 가입한 멤버가 처음 받는 그룹 알림 수준입니다. 멤버마다
                  바꿀 수 있습니다.
                </FieldDescription>
                <FieldError>{errors.defaultNotificationLevel}</FieldError>
              </Field>
              <Field data-invalid={Boolean(errors.identityPolicy)}>
                <FieldLabel htmlFor="identity-policy">
                  실명·익명 설정
                </FieldLabel>
                <NativeSelect
                  id="identity-policy"
                  name="identityPolicy"
                  defaultValue={values.identityPolicy}
                  disabled={pending}
                  aria-invalid={Boolean(errors.identityPolicy)}
                >
                  <NativeSelectOption value="identified">
                    실명만
                  </NativeSelectOption>
                  <NativeSelectOption value="optional_anonymous">
                    작성할 때 선택
                  </NativeSelectOption>
                </NativeSelect>
                <FieldError>{errors.identityPolicy}</FieldError>
              </Field>
              <Field
                orientation="horizontal"
                data-invalid={Boolean(errors.postingPolicy)}
              >
                <Checkbox
                  id="staff-only-posting"
                  name="postingPolicy"
                  value="staff"
                  defaultChecked={values.postingPolicy === "staff"}
                  disabled={pending}
                  aria-invalid={Boolean(errors.postingPolicy)}
                />
                <FieldContent>
                  <FieldLabel htmlFor="staff-only-posting">
                    운영진만 게시 가능
                  </FieldLabel>
                  <FieldDescription>
                    소유자·관리자·매니저만 게시물을 작성할 수 있습니다.
                  </FieldDescription>
                </FieldContent>
                <FieldError>{errors.postingPolicy}</FieldError>
              </Field>
              <Field
                orientation="horizontal"
                className="sm:col-span-2"
                data-invalid={Boolean(errors.hideStaffRoles)}
              >
                <Checkbox
                  id="hide-staff-roles"
                  name="hideStaffRoles"
                  value="true"
                  defaultChecked={values.hideStaffRoles}
                  disabled={pending}
                  aria-invalid={Boolean(errors.hideStaffRoles)}
                />
                <FieldContent>
                  <FieldLabel htmlFor="hide-staff-roles">
                    일반 멤버에게 운영진 역할 숨기기
                  </FieldLabel>
                  <FieldDescription>
                    소유자와 관리자를 제외한 멤버 목록에서는 운영진도 일반
                    멤버처럼 표시합니다.
                  </FieldDescription>
                </FieldContent>
                <FieldError>{errors.hideStaffRoles}</FieldError>
              </Field>
            </FieldGroup>
          </FieldSet>
        </SectionCard>

        {/* 모바일에서 위쪽 메시지는 안 보이므로 버튼 옆에 둔다. */}
        <div className="flex flex-col gap-3 px-4 md:px-0">
          {errors.form ? <FieldError>{errors.form}</FieldError> : null}
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              nativeButton={false}
              render={<Link to="/groups" />}
            >
              취소
            </Button>
            <Button type="submit" disabled={pending || previewPending}>
              {pending || previewPending ? (
                <Spinner data-icon="inline-start" />
              ) : null}
              그룹 만들기
            </Button>
          </div>
        </div>
      </Form>

      <GroupConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`'${confirmName}' 그룹을 만들까요?`}
        description={
          kind === "official"
            ? "그룹 종류와 그룹 주소는 후에 수정할 수 없습니다."
            : customSlugAllowed
              ? "그룹 주소는 후에 수정할 수 없습니다. 공개 그룹은 만든 뒤 비공개로 변경할 수 없습니다."
              : null
        }
        details={
          <dl className="flex flex-col gap-1 text-sm">
            {canCreateOfficial ? (
              <SummaryRow label="종류">{getGroupKindLabel(kind)}</SummaryRow>
            ) : null}
            {kind === "official" ? (
              <SummaryRow label="가입 방식">자동 가입</SummaryRow>
            ) : (
              <SummaryRow label="가입 방식">
                {getGroupVisibilityLabel(visibility)} ·{" "}
                {getGroupJoinMethodLabel(joinMethod)}
              </SummaryRow>
            )}
          </dl>
        }
        confirmLabel="만들기"
        pending={pending}
        onConfirm={confirmCreate}
      />
      <GroupConfirmDialog
        open={officialConfirmOpen}
        onOpenChange={setOfficialConfirmOpen}
        title={`'${confirmName}' 공식 그룹을 만들까요?`}
        description={`${
          officialTarget?.count != null
            ? `가입 대상(${officialTarget.label}) ${officialTarget.count.toLocaleString("ko-KR")}명이 자동으로 가입합니다.`
            : `가입 대상(${officialTarget?.label ?? ""})이 자동으로 가입합니다.`
        } 공식 그룹은 앱 관리자만 삭제할 수 있습니다. 그룹 종류는 바꿀 수 없습니다.`}
        confirmLabel="공식 그룹 만들기"
        pending={pending}
        onConfirm={() => {
          setOfficialConfirmOpen(false);
          submitCreate();
        }}
      />
    </div>
  );
}

function SummaryRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium">{children}</dd>
    </div>
  );
}

function SectionCard({ children }: { children: React.ReactNode }) {
  return (
    <Card
      size="sm"
      className="rounded-none shadow-none sm:rounded-xl sm:shadow-xs"
    >
      <CardContent>{children}</CardContent>
    </Card>
  );
}

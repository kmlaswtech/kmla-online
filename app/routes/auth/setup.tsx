import { useState } from "react";
import { data, Form, redirect, useNavigation } from "react-router";

import {
  AuthCard,
  DUPLICATE_STUDENT_NUMBER_MESSAGE,
  getAuthErrorMessage,
  getProfileDestination,
  getSignupDraft,
  hasErrors,
  isDuplicateStudentNumberError,
  loadAuthState,
  loadMyApplicationRejection,
  ProfileFields,
  LegalLinks,
  readProfileForm,
  readTermsAgreement,
  signOut,
  submitProfile,
  TERMS_VERSION,
  TermsAgreementField,
  validateProfileForm,
  type AuthState,
  type FieldErrors,
  type ProfileFormValues,
} from "~/features/auth";
import { Button } from "~/shared/ui/button";
import { FieldError } from "~/shared/ui/field";
import { Spinner } from "~/shared/ui/spinner";
import type { Route } from "./+types/setup";

/**
 * 로그인 상태에서만 열리는 프로필 화면이다. 이메일 인증은 `/signup`의 마지막 단계가
 * 책임지므로 여기에는 인증 코드 입력란이 없다.
 *
 * 여기로 오는 길은 셋이다. 반려되거나 차단이 풀려 `미작성`으로 돌아온 사용자의 재제출, 그리고
 * 가입 마법사에서 코드 확인까지는 통과했지만 프로필 제출만 실패해 세션만 남은 경우다.
 *
 * 프로필 제출은 이용약관 동의와 함께 가므로 여기서도 동의를 받는다.
 */
const EMPTY_VALUES: ProfileFormValues = {
  name: "",
  type: "student",
  studentNumber: "",
  classNo: "",
  cohort: "",
  gender: "",
  academicTrack: "",
  phoneNumber: "",
  birthday: "",
  dormRoom: "",
};

function initialValues(state: AuthState): ProfileFormValues {
  const profile = state.profile;

  if (!profile) {
    const draft = getSignupDraft();
    return draft?.email === state.email ? draft.values : EMPTY_VALUES;
  }

  return {
    name: profile.name,
    type: profile.type,
    studentNumber: profile.student_number ?? "",
    classNo: profile.class_no?.toString() ?? "",
    cohort: profile.cohort?.toString() ?? "",
    gender: profile.gender ?? "",
    academicTrack: profile.academic_track ?? "",
    phoneNumber: profile.phone_number ?? "",
    birthday: profile.birthday ?? "",
    dormRoom: profile.dorm_room?.toString() ?? "",
  };
}

export async function clientLoader() {
  // 반려 안내는 부가 정보라 조회가 실패해도 양식은 연다. 세션이 없으면 RPC가 거부되지만 그때는
  // 어차피 `/login`으로 보낸다. 이 화면은 이메일 인증을 마친 뒤에만 오므로, 세션이 끊겼으면 가입이
  // 아니라 로그인으로 돌아가야 한다.
  const [state, loadedRejection] = await Promise.all([
    loadAuthState(),
    loadMyApplicationRejection().catch(() => null),
  ]);
  if (!state) throw redirect("/login");

  if (state.profile && state.profile.status !== "draft") {
    const destination = getProfileDestination(state.profile);
    if (destination === "/login") await signOut();
    throw redirect(destination);
  }

  // 반려는 프로필 행이 있어야 생긴다.
  const rejection = state.profile ? loadedRejection : null;

  return { ...state, rejection, values: initialValues(state) };
}

export async function clientAction({ request }: Route.ClientActionArgs) {
  const formData = await request.formData();
  const values = readProfileForm(formData);
  const errors: FieldErrors = {
    ...validateProfileForm(values),
    terms: readTermsAgreement(formData)
      ? undefined
      : "이용약관에 동의해야 제출할 수 있어요.",
  };

  if (hasErrors(errors)) {
    return data({ errors, values }, { status: 400 });
  }

  try {
    await submitProfile(values, TERMS_VERSION);
    throw redirect("/pending");
  } catch (error) {
    if (error instanceof Response) throw error;
    const errors: FieldErrors = isDuplicateStudentNumberError(error)
      ? { studentNumber: DUPLICATE_STUDENT_NUMBER_MESSAGE }
      : { form: getAuthErrorMessage(error) };
    return data({ errors, values }, { status: 400 });
  }
}

export default function SetupPage({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const navigation = useNavigation();
  const pending = navigation.state === "submitting";
  const values = actionData?.values ?? loaderData.values;
  const errors: FieldErrors = actionData?.errors ?? {};
  const [termsChecked, setTermsChecked] = useState(false);

  return (
    <AuthCard
      title={loaderData.profile ? "가입 정보 재제출" : "프로필 설정"}
      description={
        loaderData.profile
          ? "입력한 정보를 확인하고 필요한 내용을 수정한 뒤 다시 제출해 주세요."
          : "확인에 필요한 정보입니다. 승인 전에는 기능이 제한됩니다."
      }
      wide
      footer={<LegalLinks />}
    >
      <Form method="post" className="flex flex-col gap-8">
        {loaderData.rejection ? (
          <section
            aria-labelledby="setup-rejection-title"
            className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm"
          >
            <h2 id="setup-rejection-title" className="font-medium">
              가입 신청이 반려되었습니다
            </h2>
            <p className="mt-1 break-words whitespace-pre-wrap">
              {loaderData.rejection.reason}
            </p>
            <p className="mt-2 text-muted-foreground">
              아래 정보를 고쳐 다시 제출해 주세요.
            </p>
          </section>
        ) : null}
        {errors.form ? <FieldError>{errors.form}</FieldError> : null}

        <ProfileFields values={values} errors={errors} disabled={pending} />

        <TermsAgreementField
          id="setup-terms"
          checked={termsChecked}
          onCheckedChange={setTermsChecked}
          error={termsChecked ? undefined : errors.terms}
          disabled={pending}
        />

        <Button type="submit" size="lg" disabled={!termsChecked || pending}>
          {pending ? <Spinner data-icon="inline-start" /> : null}
          가입 신청 제출
        </Button>
      </Form>
    </AuthCard>
  );
}

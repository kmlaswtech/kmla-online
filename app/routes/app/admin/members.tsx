import { data, redirect, type ClientActionFunctionArgs } from "react-router";

import {
  getAdminErrorMessage,
  isAdminAccessError,
  liftSuspension,
  listRoster,
  RosterScreen,
  setProfileAcademics,
  setProfileType,
  suspendProfile,
} from "~/features/admin";
import { reauthenticateWithPassword } from "~/features/auth";
import {
  defineAppChrome,
  isShellProfile,
  PageHeader,
  refreshShellProfile,
  useAppShell,
} from "~/features/app-shell";

export const handle = defineAppChrome({
  header: "sticky",
  bottomNav: "none",
  contentWidth: "5xl",
});

export async function clientLoader() {
  try {
    return { members: await listRoster() };
  } catch (error) {
    if (isAdminAccessError(error)) throw redirect("/");
    throw error;
  }
}

/** 이용 정지와 해제(§16.11), 재학생·졸업생 유형 수정, 학적 정보 수정. 매번 현재 비밀번호로 다시 확인한 뒤 적용한다. */
export async function clientAction({ request }: ClientActionFunctionArgs) {
  const form = await request.formData();
  const intent = form.get("intent");
  const profileId = Number(form.get("profileId"));
  const password = form.get("password");
  const reason = form.get("reason");
  const type = form.get("type");
  const studentNumber = form.get("studentNumber");
  if (
    intent !== "suspend" &&
    intent !== "lift" &&
    intent !== "set-type" &&
    intent !== "set-academics"
  )
    return data({ error: "지원하지 않는 요청입니다." }, { status: 400 });
  if (intent === "set-type" && type !== "student" && type !== "alumni")
    return data({ error: "지원하지 않는 유형입니다." }, { status: 400 });
  const cohort = Number(form.get("cohort"));
  if (
    intent === "set-academics" &&
    (!form.get("cohort") ||
      !Number.isInteger(cohort) ||
      cohort < 1 ||
      cohort > 100)
  )
    return data({ error: "기수는 1~100으로 입력해 주세요." }, { status: 400 });
  if (!Number.isSafeInteger(profileId))
    return data({ error: "잘못된 대상입니다." }, { status: 400 });
  if (typeof password !== "string" || !password)
    return data({ error: "현재 비밀번호를 입력해 주세요." }, { status: 400 });

  let days: number | null = null;
  if (intent === "suspend" && form.get("indefinite") !== "on") {
    days = Number(form.get("days"));
    if (!Number.isInteger(days))
      return data(
        { error: "기간은 1~180일로 입력해 주세요." },
        { status: 400 },
      );
  }

  try {
    await reauthenticateWithPassword(password);
    if (intent === "suspend")
      await suspendProfile(
        profileId,
        typeof reason === "string" ? reason : "",
        days,
      );
    else if (intent === "set-academics") {
      await setProfileAcademics(profileId, {
        cohort,
        // 꺼진 스위치는 폼에 실리지 않는다.
        isReturningStudent: form.get("returning") === "on",
        studentNumber:
          (typeof studentNumber === "string" && studentNumber.trim()) || null,
      });
      // 셸이 자기 기수로 메뉴와 표시를 정한다. 자기 학적을 고쳤으면 바로 새로 읽는다.
      if (isShellProfile(profileId)) await refreshShellProfile();
    } else if (intent === "set-type") {
      await setProfileType(
        profileId,
        type === "student" ? "student" : "alumni",
        (typeof studentNumber === "string" && studentNumber.trim()) || null,
      );
      // 셸의 사용자 유형이 홈 작성 범위와 메뉴를 정한다. 자기 유형을 바꿨으면 바로 새로 읽는다.
      if (isShellProfile(profileId)) await refreshShellProfile();
    } else await liftSuspension(profileId);
    return data({ ok: true });
  } catch (error) {
    if (isAdminAccessError(error)) throw redirect("/");
    return data({ error: getAdminErrorMessage(error) }, { status: 400 });
  }
}

export default function AdminMembersPage({
  loaderData,
}: {
  loaderData: Awaited<ReturnType<typeof clientLoader>>;
}) {
  const { profile } = useAppShell();
  if (profile.role !== "admin") return null;
  return (
    <>
      <PageHeader title="전체 인원" back="/admin" />
      <RosterScreen members={loaderData.members} />
    </>
  );
}

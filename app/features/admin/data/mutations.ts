import type { ProfileAcademics } from "~/features/admin/model/types";
import type { AdminContact } from "~/features/support";
import type { Json } from "~/shared/supabase/database.types";
import { getSupabase } from "~/shared/supabase/client";

export async function reviewApplications(
  profileIds: number[],
  status: "accepted" | "blocked",
): Promise<void> {
  const { error } = await getSupabase().rpc("admin_review_applications", {
    p_profile_ids: profileIds,
    p_status: status,
  });
  if (error) throw error;
}

export async function rejectApplication(
  profileId: number,
  reason: string,
): Promise<void> {
  const { error } = await getSupabase().rpc("admin_reject_application", {
    p_profile_id: profileId,
    p_reason: reason,
  });
  if (error) throw error;
}

export async function unblockApplication(profileId: number): Promise<void> {
  const { error } = await getSupabase().rpc("admin_unblock_application", {
    p_profile_id: profileId,
  });
  if (error) throw error;
}

export async function setGongangManager(
  profileId: number,
  enabled: boolean,
): Promise<void> {
  const { error } = await getSupabase().rpc("admin_set_gongang_manager", {
    p_profile_id: profileId,
    p_enabled: enabled,
  });
  if (error) throw error;
}

export async function setAppAdmin(
  profileId: number,
  enabled: boolean,
): Promise<void> {
  const { error } = await getSupabase().rpc("admin_set_app_admin", {
    p_profile_id: profileId,
    p_enabled: enabled,
  });
  if (error) throw error;
}

/** `days`가 `null`이면 무기한 정지다. */
export async function suspendProfile(
  profileId: number,
  reason: string,
  days: number | null,
): Promise<void> {
  const { error } = await getSupabase().rpc("admin_suspend_profile", {
    p_profile_id: profileId,
    p_reason: reason,
    // 빼면 RPC 기본값 `null`, 곧 무기한이다.
    p_duration_days: days ?? undefined,
  });
  if (error) throw error;
}

/**
 * 졸업 전환을 바로잡는다. 재학생으로 되돌릴 때 `studentNumber`가 `null`이면 기존 학번을 쓴다.
 */
export async function setProfileType(
  profileId: number,
  type: "student" | "alumni",
  studentNumber: string | null,
): Promise<void> {
  const { error } = await getSupabase().rpc("admin_set_profile_type", {
    p_profile_id: profileId,
    p_type: type,
    p_student_number: studentNumber ?? undefined,
  });
  if (error) throw error;
}

/** 기수·복학생 여부·학번을 한 번에 교체한다. 유형은 바꾸지 않는다. */
export async function setProfileAcademics(
  profileId: number,
  academics: ProfileAcademics,
): Promise<void> {
  const { error } = await getSupabase().rpc("admin_set_profile_academics", {
    p_profile_id: profileId,
    p_cohort: academics.cohort,
    p_is_returning_student: academics.isReturningStudent,
    p_student_number: academics.studentNumber ?? undefined,
  });
  if (error) throw error;
}

export async function liftSuspension(profileId: number): Promise<void> {
  const { error } = await getSupabase().rpc("admin_lift_suspension", {
    p_profile_id: profileId,
  });
  if (error) throw error;
}

export async function replaceAdminContacts(
  contacts: AdminContact[],
): Promise<void> {
  const { error } = await getSupabase().rpc("admin_replace_contacts", {
    p_contacts: contacts as unknown as Json,
  });
  if (error) throw error;
}

/** 비밀번호는 저장만 한다. 서버는 저장한 비밀번호를 다시 돌려주지 않는다. */
export async function setSchoolNoticeAccount(
  loginId: string,
  password: string,
): Promise<void> {
  const { error } = await getSupabase().rpc("admin_set_school_notice_account", {
    p_login_id: loginId,
    p_password: password,
  });
  if (error) throw error;
}

export async function syncSchoolNotices(): Promise<void> {
  const { error } = await getSupabase().rpc("admin_sync_school_notices");
  if (error) throw error;
}

import type {
  AcceptedUser,
  AdminApplication,
  AdminMember,
  ProfileAcademics,
  RosterMember,
  SchoolNoticeStatus,
  StorageCleanupStatus,
} from "~/features/admin/model/types";
import { getSupabase } from "~/shared/supabase/client";

export async function listApplications(
  status: "pending" | "blocked",
  offset = 0,
): Promise<AdminApplication[]> {
  const { data, error } = await getSupabase().rpc("admin_list_applications", {
    p_status: status,
    p_limit: 200,
    p_offset: offset,
  });
  if (error) throw error;
  return data ?? [];
}

export async function listAcceptedUsers(
  query?: string,
  managersOnly = false,
): Promise<AcceptedUser[]> {
  const { data, error } = await getSupabase().rpc("admin_list_accepted_users", {
    p_query: query?.length ? query : undefined,
    p_limit: 200,
    p_offset: 0,
    p_managers_only: managersOnly,
  });
  if (error) throw error;
  return data ?? [];
}

export async function listAdminMembers(
  query?: string,
  adminsOnly = false,
): Promise<AdminMember[]> {
  const { data, error } = await getSupabase().rpc("admin_list_members", {
    p_query: query?.length ? query : undefined,
    p_limit: 200,
    p_offset: 0,
    p_admins_only: adminsOnly,
  });
  if (error) throw error;
  return data ?? [];
}

export async function listRoster(): Promise<RosterMember[]> {
  const { data, error } = await getSupabase().rpc("admin_list_roster");
  if (error) throw error;
  return data ?? [];
}

/** 학적 정보 수정 대화상자가 열릴 때 그 한 사람의 값만 읽는다. 목록에는 학번을 싣지 않는다. */
export async function getProfileAcademics(
  profileId: number,
): Promise<ProfileAcademics> {
  const { data, error } = await getSupabase()
    .rpc("admin_get_profile_academics", { p_profile_id: profileId })
    .single();
  if (error) throw error;
  // 생성 타입은 `returns table` 컬럼을 non-null로 적지만 졸업생은 학번이 없을 수 있다.
  const studentNumber: string | null = data.student_number;
  return {
    cohort: data.cohort,
    isReturningStudent: data.is_returning_student,
    studentNumber,
  };
}

export async function getStorageCleanupStatus(): Promise<StorageCleanupStatus | null> {
  const { data, error } = await getSupabase().rpc(
    "admin_storage_cleanup_status",
  );
  if (error) throw error;
  return data?.[0] ?? null;
}

export async function getSchoolNoticeStatus(): Promise<SchoolNoticeStatus | null> {
  const { data, error } = await getSupabase().rpc("admin_school_notice_status");
  if (error) throw error;
  return data?.[0] ?? null;
}

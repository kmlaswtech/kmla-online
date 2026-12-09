SET local check_function_bodies = off;

CREATE OR REPLACE FUNCTION public.admin_get_profile_academics (
  p_profile_id bigint
)
  RETURNS TABLE (
    cohort               smallint,
    is_returning_student boolean,
    student_number       text
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  perform private.require_app_admin();

  return query
  select profile.cohort, profile.is_returning_student, profile.student_number
  from public.profiles as profile
  where profile.id = p_profile_id
    and profile.status = 'accepted'
    and profile.deleted_at is null
    and profile.type in ('student', 'alumni');

  if not found then
    raise exception 'student or alumni profile required' using errcode = '22023';
  end if;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."admin_get_profile_academics"(bigint) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.admin_set_profile_academics (
  p_profile_id           bigint,
  p_cohort               smallint,
  p_is_returning_student boolean,
  p_student_number       text     DEFAULT NULL::text
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  target public.profiles;
  next_student_number text := nullif(btrim(coalesce(p_student_number, '')), '');
begin
  perform private.require_app_admin();
  perform private.require_recent_password_auth();

  -- 공식 그룹 멤버십 동기화가 트리거로 따라온다. 프로필 수정 RPC와 잠금 순서를 맞춘다.
  perform private.lock_official_group_memberships();

  select profile.*
  into target
  from public.profiles as profile
  where profile.id = p_profile_id
    and profile.status = 'accepted'
    and profile.deleted_at is null
    and profile.type in ('student', 'alumni')
  for update;

  if target.id is null then
    raise exception 'student or alumni profile required' using errcode = '22023';
  end if;
  if p_cohort is null or p_is_returning_student is null then
    raise exception 'invalid school record' using errcode = '22023';
  end if;
  if target.type = 'student' and next_student_number is null then
    raise exception 'student number required' using errcode = '22023';
  end if;
  -- 재학생을 졸업한 기수로 옮기면 다음 졸업 전환까지 어긋난 채 남는다. 졸업생 전환을 먼저 하게 한다.
  -- 두 값이 그대로면 보지 않는다: 잘못된 졸업을 되돌린 재학생은 졸업한 기수에 남아도 학번은 고쳐야 한다.
  -- 졸업생은 막지 않는다: 유형 전환도 재학 중인 기수의 졸업생을 허용한다.
  if target.type = 'student'
    and (p_cohort, p_is_returning_student) is distinct from (target.cohort, target.is_returning_student)
    and p_cohort + p_is_returning_student::integer
      < private.school_year_freshman_cohort((now() at time zone 'Asia/Seoul')::date) - 2 then
    raise exception 'cohort already graduated' using errcode = '22023';
  end if;

  update public.profiles
  set cohort = p_cohort,
    is_returning_student = p_is_returning_student,
    student_number = next_student_number
  where id = target.id;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."admin_set_profile_academics"(bigint, smallint, boolean, text) FROM PUBLIC, "anon", "service_role";

GRANT EXECUTE ON FUNCTION "public"."admin_get_profile_academics"(bigint) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."admin_get_profile_academics"(bigint) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."admin_get_profile_academics"(bigint) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."admin_set_profile_academics"(bigint, smallint, boolean, text) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."admin_set_profile_academics"(bigint, smallint, boolean, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."admin_set_profile_academics"(bigint, smallint, boolean, text) TO "postgres";

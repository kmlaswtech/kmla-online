SET local check_function_bodies = off;

DROP FUNCTION "public"."admin_list_roster"();

CREATE OR REPLACE FUNCTION public.admin_list_roster()
  RETURNS TABLE (
    profile_id            bigint,
    pub_id                text,
    name                  text,
    profile_type          public.profile_type,
    cohort                smallint,
    department            text,
    is_app_admin          boolean,
    approved_at           timestamp with time zone,
    is_suspended          boolean,
    suspension_expires_at timestamp with time zone,
    is_returning_student  boolean
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  perform private.require_app_admin();

  -- 화면이 기수·유형별 인원 수를 세고 필터·정렬·CSV를 브라우저에서 하므로 승인된 사용자 전체를 한 번에 돌려준다.
  return query
  select
    profile.id, profile.pub_id, profile.name, profile.type, profile.cohort,
    profile.department, profile.role = 'admin', profile.status_updated_at,
    suspension.id is not null, suspension.expires_at, profile.is_returning_student
  from public.profiles as profile
  left join private.profile_suspensions as suspension
    on suspension.profile_id = profile.id
    and suspension.ended_at is null
    and (suspension.expires_at is null or suspension.expires_at > now())
  where profile.status = 'accepted'
    and profile.deleted_at is null
  order by profile.name, profile.id;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."admin_list_roster"() FROM PUBLIC, "anon", "service_role";

GRANT EXECUTE ON FUNCTION "public"."admin_list_roster"() TO "authenticated";

REVOKE ALL ON FUNCTION "public"."admin_list_roster"() FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."admin_list_roster"() TO "postgres";

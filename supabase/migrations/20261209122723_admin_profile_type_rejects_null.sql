SET local check_function_bodies = off;

CREATE OR REPLACE FUNCTION public.admin_set_profile_type (
  p_profile_id     bigint,
  p_type           public.profile_type,
  p_student_number text                DEFAULT NULL::text
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  target public.profiles;
  next_student_number text;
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
  for update;

  if target.id is null then
    raise exception 'accepted profile required' using errcode = '22023';
  end if;
  -- 교사로 바꾸면 기수와 학적 정보를 모두 잃는다. 졸업 전환을 바로잡는 두 방향만 연다.
  -- NULL은 `not in`을 NULL로 지나가 아래 else 갈래에서 재학생이 되므로 따로 막는다.
  if p_type is null
    or target.type not in ('student', 'alumni')
    or p_type not in ('student', 'alumni') then
    raise exception 'only students and alumni can change type' using errcode = '22023';
  end if;
  if target.type = p_type then
    raise exception 'profile type unchanged' using errcode = '22023';
  end if;

  if p_type = 'alumni' then
    -- 3월 1일 졸업 전환(`private.graduate_students`)과 같이 재학 중에만 쓰는 정보를 비운다.
    update public.profiles
    set type = 'alumni', class_no = null, dorm_room = null, department = null
    where id = target.id;
  else
    next_student_number := coalesce(
      nullif(btrim(coalesce(p_student_number, '')), ''),
      target.student_number
    );
    if next_student_number is null then
      raise exception 'student number required' using errcode = '22023';
    end if;
    update public.profiles
    set type = 'student', student_number = next_student_number
    where id = target.id;
  end if;
end;
$function$;

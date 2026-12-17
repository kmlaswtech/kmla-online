SET local check_function_bodies = off;

CREATE OR REPLACE FUNCTION private.graduate_students (
  p_on date DEFAULT ((now() AT TIME ZONE 'Asia/Seoul'::text))::date
)
  RETURNS integer
  LANGUAGE plpgsql
  SET search_path TO ''
  AS $function$
declare
  -- 복학생은 다음 기수(`cohort + 1`)와 함께 졸업한다. 이보다 앞선 기수는 모두 졸업했다.
  oldest_enrolled_cohort integer := private.school_year_freshman_cohort(p_on) - 2;
  graduated_count integer;
begin
  -- 공식 그룹 멤버십 동기화가 트리거로 따라온다. 프로필 수정 RPC와 잠금 순서를 맞춘다.
  perform private.lock_official_group_memberships();

  -- 그해 졸업 기수만이 아니라 앞선 기수 전부를 본다. 놓친 해가 있어도 다음 실행이 따라잡는다.
  -- 승인 대기도 바꿔야 졸업한 사람이 재학생으로 승인되지 않는다.
  update public.profiles as profile
  set
    type = 'alumni',
    class_no = null,
    dorm_room = null,
    department = null
  where profile.type = 'student'
    and profile.status <> 'withdrawn'
    and profile.deleted_at is null
    and profile.cohort + case when profile.is_returning_student then 1 else 0 end
      < oldest_enrolled_cohort;

  get diagnostics graduated_count = row_count;
  return graduated_count;
end;
$function$;

CREATE OR REPLACE FUNCTION private.notification_push_allowed (
  p_notification                 public.notifications,
  p_subscription_created_at      timestamp with time zone,
  p_subscription_expiration_time timestamp with time zone
)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  -- 집계 알림은 행이 먼저 있고 활동이 뒤에 붙는다. 구독 뒤에 새로 붙은 답글은 그 기기로 보내야
  -- 하므로 최초 생성 시각이 아니라 마지막 활동 시각과 비교한다.
  select p_subscription_created_at <= p_notification.last_activity_at
    and (
      p_subscription_expiration_time is null
      or p_subscription_expiration_time > now()
    )
    and p_notification.kind not in ('post_reacted', 'comment_reacted', 'application_submitted')
    -- 운영 조치와 졸업 전환은 분류별 설정으로 끄지 못한다. 졸업 전환은 계정 분류지만 이용할 수 있는
    -- 기능이 바뀌는 일이라 한 번은 알린다.
    and (
      p_notification.category = 'moderation'
      or p_notification.kind = 'profile_graduated'
      or case p_notification.category
        when 'content' then coalesce(preference.content_push_enabled, true)
        when 'timeline' then coalesce(preference.timeline_push_enabled, true)
        when 'group' then coalesce(preference.group_push_enabled, true)
        when 'account' then coalesce(preference.account_push_enabled, true)
        when 'school' then coalesce(preference.school_push_enabled, true)
        when 'poke' then coalesce(preference.poke_push_enabled, true)
        when 'moderation' then true
      end
    )
    -- 그룹 알림 수준 하나가 인앱과 Push를 함께 정한다. 새 게시물은 `all`에서만 간다(§7.16).
    and (
      p_notification.kind <> 'group_posted'
      or exists (
        select 1
        from public.group_memberships as membership
        join public.groups as group_record on group_record.id = membership.group_id
        where membership.group_id = p_notification.group_id
          and membership.profile_id = p_notification.recipient_profile_id
          and coalesce(membership.notification_level, group_record.default_notification_level) = 'all'
      )
    )
  from (select 1) as singleton
  left join public.notification_preferences as preference
    on preference.profile_id = p_notification.recipient_profile_id;
$function$;

CREATE OR REPLACE FUNCTION private.notify_official_group_joined()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  group_record public.groups;
begin
  select group_data.* into group_record
  from public.groups as group_data where group_data.id = new.group_id;
  -- 앱 관리자는 모든 공식 그룹에 들어가므로(ADR-0004) 그룹마다 알리지 않는다. 임명 알림이 따로 간다.
  -- 재학생↔졸업생 전환으로 들어온 그룹도 알리지 않는다(`private.sync_profile_official_memberships`).
  if group_record.kind = 'official'
    and coalesce(pg_catalog.current_setting('app.silent_official_join', true), '') <> 'on'
    and private.current_profile_id() is not null
    and private.current_profile_id() is distinct from new.profile_id
    and not exists (
      select 1 from public.profiles as profile
      where profile.id = new.profile_id and profile.role = 'admin'
    ) then
    perform private.emit_notification(
      -- 가입 대상에서 빠졌다 다시 들어오면 새 알림이다. 멤버십마다 새로 생기는 ID로 구분한다.
      'official-group-joined:' || new.id::text,
      new.profile_id, 'official_group_joined', 'normal', 'group', 'system', null,
      group_record.name, null, '공식 그룹에 자동 가입되었습니다.', new.group_id
    );
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION private.notify_profile_graduated()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  if new.status = 'accepted' and new.deleted_at is null then
    perform private.emit_notification(
      'profile-graduated:' || new.id::text || ':' || txid_current()::text,
      new.id, 'profile_graduated', 'normal', 'account', 'system', null, null, null,
      '졸업생으로 전환되었습니다.', null, null, null, new.id
    );
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION private.school_year_freshman_cohort (
  p_on date
)
  RETURNS smallint
  LANGUAGE sql
  IMMUTABLE
  SET search_path TO ''
  AS $function$
  -- 학년도는 3월 1일에 바뀐다(졸업 전환과 같은 경계). 1기가 1996학년도에 입학했으므로 그 학년도의
  -- 신입 기수는 학년도 - 1995이고, 재학 기수는 그 아래 두 기수까지다.
  select (extract(year from (p_on - interval '2 months'))::integer - 1995)::smallint;
$function$;

CREATE OR REPLACE FUNCTION private.sync_profile_official_memberships()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  removed_group_names text[];
  -- 재학생↔졸업생 전환은 그룹마다 알리지 않는다. 졸업생이 되면 졸업 전환 알림 하나가
  -- (`private.notify_profile_graduated`) 대신 알리고, 관리자가 재학생으로 되돌리면 알리지 않는다.
  school_status_changed boolean := tg_op = 'UPDATE'
    and old.type is distinct from new.type
    and old.type in ('student', 'alumni')
    and new.type in ('student', 'alumni');
begin
  if not (
    tg_op = 'INSERT'
    or old.status is distinct from new.status
    or old.type is distinct from new.type
    or old.cohort is distinct from new.cohort
    or old.is_returning_student is distinct from new.is_returning_student
    or old.deleted_at is distinct from new.deleted_at
    or old.role is distinct from new.role
  ) then
    return new;
  end if;

  perform private.lock_official_group_memberships();

  if new.status = 'accepted' and new.deleted_at is null then
    -- 앱 관리자는 모든 공식 그룹의 그룹 관리자다(ADR-0004). 올리기는 아래 삽입이 맡는다. 물러나면
    -- 관리자 역할을 거두고 아래의 대상 판정으로 남길지 정한다. 소유자는 건드리지 않는다.
    if tg_op = 'UPDATE' and old.role = 'admin' and new.role <> 'admin' then
      update public.group_memberships as membership
      set role = 'member'
      from public.groups as group_record
      where membership.group_id = group_record.id
        and membership.profile_id = new.id
        and group_record.kind = 'official'
        and membership.role = 'admin';
    end if;

    perform pg_catalog.set_config(
      'app.silent_official_join', case when school_status_changed then 'on' else 'off' end, true
    );
    insert into public.group_memberships as membership (group_id, profile_id, role)
    select group_record.id, new.id, private.official_group_member_role(new)
    from public.groups as group_record
    where private.official_group_eligible(group_record, new)
    on conflict on constraint group_memberships_pkey do update
      set role = 'admin'
      where excluded.role = 'admin'
        and membership.role in ('manager', 'member');
    perform pg_catalog.set_config('app.silent_official_join', 'off', true);

    -- 졸업도 예외가 아니다. 대상에서 벗어나면 소유자가 아닌 멤버십을 모두 지우고, 한 번의
    -- 변경으로 빠진 그룹들을 알림 하나로 묶는다(§7.1, §14.4).
    with removed as (
      delete from public.group_memberships as membership
      using public.groups as group_record
      where membership.group_id = group_record.id
        and membership.profile_id = new.id
        and group_record.kind = 'official'
        and membership.role <> 'owner'
        and not private.official_group_eligible(group_record, new)
      returning group_record.name
    )
    select array_agg(removed.name order by removed.name)
    into removed_group_names
    from removed;

    if removed_group_names is not null and not school_status_changed then
      perform private.notify_official_groups_left(new.id, removed_group_names);
    end if;
  else
    if exists (
      select 1
      from public.group_memberships as membership
      join public.groups as group_record on group_record.id = membership.group_id
      where membership.profile_id = new.id
        and membership.role = 'owner'
        and group_record.kind = 'official'
    ) then
      raise exception 'official group owner must transfer ownership before losing eligibility'
        using errcode = '23514';
    end if;

    delete from public.group_memberships as membership
    using public.groups as group_record
    where membership.group_id = group_record.id
      and membership.profile_id = new.id
      and group_record.kind = 'official';
  end if;

  return new;
end;
$function$;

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
  if target.type not in ('student', 'alumni') or p_type not in ('student', 'alumni') then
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

REVOKE ALL ON FUNCTION "public"."admin_set_profile_type"(bigint, public.profile_type, text) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.list_birthdays (
  p_reference_date date,
  p_scope          text DEFAULT 'month'::text
)
  RETURNS TABLE (
    pub_id               text,
    name                 text,
    avatar_path          text,
    cohort               smallint,
    is_returning_student boolean,
    birthday_month       smallint,
    birthday_day         smallint,
    birthday_date        date
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  range_start date;
  range_end date;
  current_cohort smallint;
begin
  if p_reference_date is null then
    raise exception 'reference date is required' using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.profiles as viewer
    where viewer.auth_user_id = auth.uid()
      and viewer.status = 'accepted'
      and viewer.deleted_at is null
      and not private.profile_suspended(viewer.id)
  ) then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;

  if p_scope = 'today' then
    range_start := p_reference_date;
    range_end := p_reference_date;
  elsif p_scope = 'month' then
    range_start := (p_reference_date - interval '1 month')::date;
    range_end := (p_reference_date + interval '1 month')::date;
  elsif p_scope = 'year' then
    range_start := p_reference_date;
    range_end := (p_reference_date + interval '1 year - 1 day')::date;
  else
    raise exception 'birthday scope must be today, month, or year' using errcode = '22023';
  end if;

  current_cohort := private.school_year_freshman_cohort(p_reference_date);

  return query
  with eligible_profiles as (
    select
      profile.pub_id,
      profile.name,
      profile.avatar_path,
      profile.cohort,
      profile.is_returning_student,
      profile.birthday
    from public.profiles as profile
    where profile.status = 'accepted'
      and profile.deleted_at is null
      and profile.birthday is not null
      and (
        profile.type = 'teacher'
        -- 복학생은 함께 생활하는 기수(`cohort + 1`)로 센다. 1·2학년에도 복학생이 있다.
        or (
          profile.type = 'student'
          and profile.cohort + case when profile.is_returning_student then 1 else 0 end
            between current_cohort - 2 and current_cohort
        )
      )
  ), anniversaries as (
    select
      profile.pub_id,
      profile.name,
      profile.avatar_path,
      profile.cohort,
      profile.is_returning_student,
      extract(month from profile.birthday)::smallint as birthday_month,
      extract(day from profile.birthday)::smallint as birthday_day,
      make_date(
        calendar_year.value,
        extract(month from profile.birthday)::integer,
        least(
          extract(day from profile.birthday)::integer,
          extract(
            day from (
              make_date(
                calendar_year.value,
                extract(month from profile.birthday)::integer,
                1
              ) + interval '1 month - 1 day'
            )
          )::integer
        )
      ) as birthday_date
    from eligible_profiles as profile
    cross join lateral generate_series(
      extract(year from range_start)::integer,
      extract(year from range_end)::integer
    ) as calendar_year(value)
  )
  select
    anniversary.pub_id,
    anniversary.name,
    anniversary.avatar_path,
    anniversary.cohort,
    anniversary.is_returning_student,
    anniversary.birthday_month,
    anniversary.birthday_day,
    anniversary.birthday_date
  from anniversaries as anniversary
  where anniversary.birthday_date between range_start and range_end
  order by anniversary.birthday_date, anniversary.name, anniversary.pub_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.submit_my_profile (
  p_name           text,
  p_type           public.profile_type,
  p_student_number text                          DEFAULT NULL::text,
  p_class_no       smallint                      DEFAULT NULL::smallint,
  p_cohort         smallint                      DEFAULT NULL::smallint,
  p_gender         public.profile_gender         DEFAULT NULL::public.profile_gender,
  p_academic_track public.profile_academic_track DEFAULT NULL::public.profile_academic_track,
  p_phone_number   text                          DEFAULT NULL::text,
  p_birthday       date                          DEFAULT NULL::date,
  p_dorm_room      smallint                      DEFAULT NULL::smallint,
  p_terms_version  date                          DEFAULT NULL::date
)
  RETURNS public.profiles
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  caller_id uuid := auth.uid();
  existing_profile public.profiles;
  submitted_profile public.profiles;
begin
  if caller_id is null then
    raise exception 'authentication required' using errcode = '42501';
  end if;

  if not exists (
    select 1
    from auth.users
    where id = caller_id
      and email_confirmed_at is not null
  ) then
    raise exception 'email confirmation required' using errcode = '42501';
  end if;

  -- 가입 신청은 이용약관 계약을 맺는 시점이라, 화면에서 본 판이 시행 중인 판과 같아야 한다.
  if p_terms_version is distinct from private.current_terms_version() then
    raise exception 'current terms agreement required' using errcode = '22023';
  end if;

  -- 졸업한 기수는 졸업생으로 신청한다. 가입 때는 복학생 여부를 받지 않으므로 재학 중인 가장 오래된
  -- 기수보다 한 기수 앞(그 기수와 함께 졸업할 복학생)까지는 받는다. 그 기수의 일반 재학생으로 들어오면
  -- 다음 3월 1일 졸업 전환이 정리한다.
  if p_type = 'student'
    and p_cohort < private.school_year_freshman_cohort((now() at time zone 'Asia/Seoul')::date) - 3 then
    raise exception 'graduated cohort cannot apply as student' using errcode = '22023';
  end if;

  -- 이 프로필의 공식 그룹 멤버십 동기화가 트리거로 따라온다. 동기화 잠금을 프로필 행보다 먼저 잡아
  -- 가입 대상 변경과 잠금 순서를 맞춘다.
  perform private.lock_official_group_memberships();

  select profile.*
  into existing_profile
  from public.profiles as profile
  where profile.auth_user_id = caller_id
  for update;

  if found and existing_profile.status <> 'draft' then
    raise exception 'profile cannot be submitted in its current state'
      using errcode = '55000';
  end if;

  if existing_profile.id is null then
    insert into public.profiles (
      auth_user_id, name, type, student_number, class_no, cohort, gender,
      academic_track, phone_number, birthday, dorm_room, terms_version,
      terms_agreed_at
    )
    values (
      caller_id, btrim(p_name), p_type, nullif(btrim(p_student_number), ''),
      p_class_no, p_cohort, p_gender, p_academic_track,
      nullif(btrim(p_phone_number), ''), p_birthday, p_dorm_room,
      p_terms_version, now()
    )
    returning * into submitted_profile;
  else
    update public.profiles
    set
      name = btrim(p_name),
      type = p_type,
      student_number = nullif(btrim(p_student_number), ''),
      class_no = p_class_no,
      cohort = p_cohort,
      gender = p_gender,
      academic_track = p_academic_track,
      phone_number = nullif(btrim(p_phone_number), ''),
      birthday = p_birthday,
      dorm_room = p_dorm_room,
      terms_version = p_terms_version,
      terms_agreed_at = now(),
      status = 'pending',
      submitted_at = now(),
      status_updated_at = now(),
      status_updated_by = null,
      deleted_at = null
    where id = existing_profile.id
    returning * into submitted_profile;
  end if;

  return submitted_profile;
end;
$function$;

CREATE TRIGGER profiles_notify_graduated
  AFTER UPDATE OF TYPE ON public.profiles
  FOR EACH ROW
  WHEN (((old.type = 'student'::public.profile_type) AND (new.type = 'alumni'::public.profile_type)))
  EXECUTE FUNCTION private.notify_profile_graduated();

REVOKE ALL ON FUNCTION "private"."graduate_students"(date) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."notify_profile_graduated"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."school_year_freshman_cohort"(date) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "public"."admin_set_profile_type"(bigint, public.profile_type, text) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."admin_set_profile_type"(bigint, public.profile_type, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."admin_set_profile_type"(bigint, public.profile_type, text) TO "postgres";

SELECT cron.schedule_in_database('graduate-students-yearly', '0 0 1 3 *', 'select private.graduate_students()', 'postgres', NULL, true);


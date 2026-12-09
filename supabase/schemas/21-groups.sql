-- Declarative schema source of truth. Edit this file first, then generate and manually review the migration.


CREATE TYPE "public"."group_identity_policy" AS ENUM (
    'identified',
    'optional_anonymous'
);

ALTER TYPE "public"."group_identity_policy" OWNER TO "postgres";

-- 공식 그룹 가입 대상(기능 명세 §7.1).
CREATE TYPE "public"."group_eligibility" AS ENUM (
    'everyone',
    'profile_types',
    'cohorts'
);

ALTER TYPE "public"."group_eligibility" OWNER TO "postgres";

-- 비공식 그룹 가입 방식(기능 명세 §7.5). 초대 링크는 가입 방식과 무관한 별도 경로다.
CREATE TYPE "public"."group_join_method" AS ENUM (
    'open',
    'approval'
);

ALTER TYPE "public"."group_join_method" OWNER TO "postgres";

-- 그룹 알림 수준(기능 명세 §7.16). 한 수준이 인앱과 Web Push를 함께 정한다.
CREATE TYPE "public"."group_notification_level" AS ENUM (
    'direct',
    'all'
);

ALTER TYPE "public"."group_notification_level" OWNER TO "postgres";

-- 비공식 그룹 공개 여부(기능 명세 §7.5).
CREATE TYPE "public"."group_visibility" AS ENUM (
    'public',
    'private'
);

ALTER TYPE "public"."group_visibility" OWNER TO "postgres";

CREATE TYPE "public"."group_kind" AS ENUM (
    'official',
    'unofficial'
);

ALTER TYPE "public"."group_kind" OWNER TO "postgres";

CREATE TYPE "public"."group_media_slot" AS ENUM (
    'icon',
    'cover'
);

ALTER TYPE "public"."group_media_slot" OWNER TO "postgres";

CREATE TYPE "public"."group_media_status" AS ENUM (
    'pending',
    'ready',
    'deleted'
);

ALTER TYPE "public"."group_media_status" OWNER TO "postgres";

CREATE TYPE "public"."group_member_role" AS ENUM (
    'owner',
    'admin',
    'manager',
    'member'
);

ALTER TYPE "public"."group_member_role" OWNER TO "postgres";

CREATE TYPE "public"."group_posting_policy" AS ENUM (
    'members',
    'staff'
);

ALTER TYPE "public"."group_posting_policy" OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "private"."assert_group_invite_manager"("p_group_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  target_group public.groups;
  caller_role public.group_member_role;
begin
  select group_record.*
  into target_group
  from public.groups as group_record
  where group_record.id = p_group_id;

  if target_group.id is null then
    raise exception 'group not found' using errcode = 'P0002';
  end if;

  -- 공식 그룹에는 초대할 사람이 없다. 가입 대상은 트리거로 자동 가입하고, 대상 밖의 사람은
  -- `sync_profile_official_memberships`가 다시 지운다.
  if target_group.kind = 'official' then
    raise exception 'official groups cannot be invited to' using errcode = '55000';
  end if;

  select membership.role
  into caller_role
  from public.group_memberships as membership
  where membership.group_id = p_group_id
    and membership.profile_id = private.current_profile_id();

  if caller_role is null or caller_role not in ('owner', 'admin') then
    raise exception 'group staff required' using errcode = '42501';
  end if;
end;
$$;

ALTER FUNCTION "private"."assert_group_invite_manager"("p_group_id" "uuid") OWNER TO "postgres";

-- 공식 그룹 멤버십 동기화를 한 줄로 세운다. 프로필 변경(동기화 트리거를 부르는 쪽)과 그룹 쪽 동기화
-- 모두 이 잠금을 프로필·그룹 행보다 먼저 잡아야 교착에 빠지지 않는다.
CREATE OR REPLACE FUNCTION "private"."lock_official_group_memberships"() RETURNS "void"
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$
  select pg_catalog.pg_advisory_xact_lock(4815162342);
$$;

ALTER FUNCTION "private"."lock_official_group_memberships"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "private"."can_manage_group"("p_group_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select auth.uid() is not null and exists (
    select 1
    from public.group_memberships as membership
    where membership.group_id = p_group_id
      and membership.profile_id = private.current_profile_id()
      and membership.role in ('owner', 'admin')
  );
$$;

ALTER FUNCTION "private"."can_manage_group"("p_group_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "private"."can_read_group_media"("p_object_path" "text") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.groups as group_record
      join public.profiles as profile
        on profile.auth_user_id = auth.uid()
        and profile.status = 'accepted'
        and profile.deleted_at is null
        and not private.profile_suspended(profile.id)
      where p_object_path in (group_record.icon_path, group_record.cover_path)
        and (
          (group_record.kind = 'official' and profile.role = 'admin')
          or (
            group_record.kind = 'unofficial'
            and group_record.visibility = 'public'
            and profile.type = any(group_record.audience_profile_types)
          )
          or private.is_group_member(group_record.id)
        )
    );
$$;

ALTER FUNCTION "private"."can_read_group_media"("p_object_path" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "private"."can_request_group_join"("p_group_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  -- 비공개 승인 가입 그룹은 요청자의 RLS로 그룹 행이 보이지 않는다. 그래서 정책 대신 여기서 확인한다.
  -- 비공개 그룹은 링크를 받은 모든 승인 사용자가, 공개 그룹은 공개 대상만 요청한다(§7.5).
  select exists (
    select 1
    from public.groups as group_record
    join public.profiles as profile
      on profile.id = private.current_profile_id()
    where group_record.id = p_group_id
      and group_record.kind = 'unofficial'
      and group_record.join_method = 'approval'
      and (
        group_record.visibility = 'private'
        or profile.type = any(group_record.audience_profile_types)
      )
  )
  and not private.is_group_member(p_group_id);
$$;

ALTER FUNCTION "private"."can_request_group_join"("p_group_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "private"."can_upload_group_media"("p_object_path" "text") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select exists (
    select 1
    from public.group_media_objects as media
    where media.object_path = p_object_path
      and media.status = 'pending'
      and private.can_manage_group(media.group_id)
  );
$$;

ALTER FUNCTION "private"."can_upload_group_media"("p_object_path" "text") OWNER TO "postgres";



CREATE OR REPLACE FUNCTION "private"."initialize_group_memberships"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  creator public.profiles;
begin
  select profile.*
  into creator
  from public.profiles as profile
  where profile.id = new.created_by
    and profile.status = 'accepted'
    and profile.deleted_at is null;

  if creator.id is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;

  if new.kind = 'official'
    and (creator.role <> 'admin' or creator.type = 'teacher') then
    raise exception 'official group creation is not allowed' using errcode = '42501';
  end if;

  if new.kind = 'official' then
    perform private.lock_official_group_memberships();

    insert into public.group_memberships (group_id, profile_id, role)
    select new.id, profile.id, private.official_group_member_role(profile)
    from public.profiles as profile
    where private.official_group_eligible(new, profile)
    on conflict on constraint group_memberships_pkey do nothing;
  end if;

  insert into public.group_memberships (group_id, profile_id, role)
  values (new.id, creator.id, 'owner')
  on conflict on constraint group_memberships_pkey do update set role = excluded.role;

  return new;
end;
$$;

ALTER FUNCTION "private"."initialize_group_memberships"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "private"."is_group_member"("p_group_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select exists (
    select 1
    from public.group_memberships as membership
    where membership.group_id = p_group_id
      and membership.profile_id = private.current_profile_id()
  );
$$;

ALTER FUNCTION "private"."is_group_member"("p_group_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "private"."lock_group_for_join_request"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  current_join_method public.group_join_method;
begin
  select group_record.join_method
  into current_join_method
  from public.groups as group_record
  where group_record.id = new.group_id
  for update;

  if current_join_method is distinct from 'approval' then
    raise exception 'group does not accept join requests' using errcode = '55000';
  end if;

  return new;
end;
$$;

ALTER FUNCTION "private"."lock_group_for_join_request"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "private"."prevent_group_identity_changes"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  -- 그룹 종류는 `convert_group_to_official`·`convert_group_to_unofficial`만 바꾼다(§7.21).
  -- 클라이언트에는 그룹 행 UPDATE 권한이 없으므로 여기서 막지 않는다.
  if new.id <> old.id
    or new.slug <> old.slug
    or new.slug_is_custom <> old.slug_is_custom then
    raise exception 'group identity cannot be changed' using errcode = '55000';
  end if;

  return new;
end;
$$;

ALTER FUNCTION "private"."prevent_group_identity_changes"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "private"."recount_group_members"("p_group_id" "uuid") RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  update public.groups as group_record
  set member_count = (
    select count(*)::bigint
    from public.group_memberships as membership
    where membership.group_id = p_group_id
  )
  where group_record.id = p_group_id;
$$;

ALTER FUNCTION "private"."recount_group_members"("p_group_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "private"."sync_group_member_count"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if tg_op = 'INSERT' then
    update public.groups
    set member_count = member_count + 1
    where id = new.group_id;
  elsif tg_op = 'DELETE' then
    update public.groups
    set member_count = greatest(member_count - 1, 0)
    where id = old.group_id;
  end if;

  return coalesce(new, old);
end;
$$;

ALTER FUNCTION "private"."sync_group_member_count"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "private"."sync_official_group_members"("p_group_id" "uuid", OUT "added_count" bigint, OUT "removed_count" bigint) RETURNS "record"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  target_group public.groups;
  removed record;
begin
  perform private.lock_official_group_memberships();

  select group_record.* into target_group
  from public.groups as group_record
  where group_record.id = p_group_id and group_record.kind = 'official';

  if target_group.id is null then
    raise exception 'official group not found' using errcode = 'P0002';
  end if;

  -- 앱 관리자가 이미 멤버면 관리자로 올린다. 역할이 어긋나 있어도 동기화할 때마다 바로잡힌다(ADR-0004).
  with upserted as (
    insert into public.group_memberships as membership (group_id, profile_id, role)
    select target_group.id, profile.id, private.official_group_member_role(profile)
    from public.profiles as profile
    where private.official_group_eligible(target_group, profile)
    on conflict on constraint group_memberships_pkey do update
      set role = 'admin'
      where excluded.role = 'admin'
        and membership.role in ('manager', 'member')
    returning (xmax = 0) as inserted
  )
  select count(*) filter (where inserted) into added_count from upserted;

  -- 멤버십은 가입 대상을 양방향으로 따른다. 대상 밖에 남는 것은 소유자뿐이다. 앱 관리자는 대상에
  -- 늘 들어 있다(§7.1, ADR-0004).
  removed_count := 0;
  for removed in
    delete from public.group_memberships as membership
    using public.profiles as profile
    where membership.group_id = target_group.id
      and profile.id = membership.profile_id
      and membership.role <> 'owner'
      and not private.official_group_eligible(target_group, profile)
    returning membership.profile_id
  loop
    removed_count := removed_count + 1;
    perform private.notify_official_groups_left(removed.profile_id, array[target_group.name]);
  end loop;
end;
$$;

ALTER FUNCTION "private"."sync_official_group_members"("p_group_id" "uuid", OUT "added_count" bigint, OUT "removed_count" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "private"."sync_profile_official_memberships"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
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
$$;

ALTER FUNCTION "private"."sync_profile_official_memberships"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."accept_group_invite"("p_token" "text") RETURNS "text"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  caller_profile public.profiles;
  invite_record private.group_invites;
  invited_group public.groups;
begin
  select profile.*
  into caller_profile
  from public.profiles as profile
  where profile.auth_user_id = auth.uid()
    and profile.status = 'accepted'
    and profile.deleted_at is null
    and not private.profile_suspended(profile.id);

  if caller_profile.id is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;

  select invite.*
  into invite_record
  from private.group_invites as invite
  where invite.token = p_token;

  if invite_record.group_id is null then
    raise exception 'invite not found' using errcode = 'P0002';
  end if;

  if invite_record.expires_at <= now() then
    raise exception 'invite expired' using errcode = '55000';
  end if;

  -- 그룹 종류가 전환될 수 있으므로(§7.21) 행을 잠근 뒤 읽는다. 진행 중인 공식 전환이 커밋되면 그 뒤의
  -- 종류를 본다.
  select group_record.*
  into invited_group
  from public.groups as group_record
  where group_record.id = invite_record.group_id
  for update;

  if invited_group.id is null then
    raise exception 'invite not found' using errcode = 'P0002';
  end if;

  -- 발급 시점에도 막지만, 링크가 만들어진 뒤 그룹이 공식으로 바뀌는 경로가 생기더라도
  -- 수락이 뚫리지 않도록 여기서 한 번 더 본다.
  if invited_group.kind = 'official' then
    raise exception 'official groups cannot be invited to' using errcode = '55000';
  end if;

  if not exists (
    select 1
    from public.group_memberships as membership
    where membership.group_id = invited_group.id
      and membership.profile_id = caller_profile.id
  ) and not caller_profile.type = any(invite_record.allowed_profile_types) then
    raise exception 'profile type is not allowed by invite' using errcode = '42501';
  end if;

  -- 이미 멤버면 역할을 그대로 둔다. 관리자가 자기 링크를 눌러 멤버로 강등되면 안 된다.
  insert into public.group_memberships (group_id, profile_id, role)
  values (invited_group.id, caller_profile.id, 'member')
  on conflict on constraint group_memberships_pkey do nothing;

  -- 대기 중이던 가입 요청을 걷어 낸다. 남겨 두면 운영진 목록에 유령이 쌓이고, 요청이 남아
  -- 있는 동안에는 `update_group_settings`가 가입 정책 변경도 막는다.
  delete from public.group_join_requests as join_request
  where join_request.group_id = invited_group.id
    and join_request.profile_id = caller_profile.id;

  return invited_group.slug;
end;
$$;

ALTER FUNCTION "public"."accept_group_invite"("p_token" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."approve_group_join_request"("p_group_id" "uuid", "p_request_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  caller_profile_id bigint := private.current_profile_id();
  requested_profile_id bigint;
begin
  if auth.uid() is null or caller_profile_id is null then
    raise exception 'group administrator required' using errcode = '42501';
  end if;

  perform 1 from public.groups where id = p_group_id for update;

  if not exists (
    select 1
    from public.group_memberships as caller_membership
    where caller_membership.group_id = p_group_id
      and caller_membership.profile_id = caller_profile_id
      and caller_membership.role in ('owner', 'admin')
  ) then
    raise exception 'group administrator required' using errcode = '42501';
  end if;

  delete from public.group_join_requests as join_request
  where join_request.group_id = p_group_id
    and join_request.id = p_request_id
  returning join_request.profile_id into requested_profile_id;

  if requested_profile_id is null then
    raise exception 'join request not found' using errcode = 'P0002';
  end if;

  if not exists (
    select 1
    from public.profiles as profile
    where profile.id = requested_profile_id
      and profile.status = 'accepted'
      and profile.deleted_at is null
  ) then
    raise exception 'requesting profile is no longer eligible' using errcode = '55000';
  end if;

  insert into public.group_memberships (group_id, profile_id, role)
  values (p_group_id, requested_profile_id, 'member')
  on conflict on constraint group_memberships_pkey do nothing;

  perform private.emit_notification(
    'group-join-approved:' || p_request_id::text,
    requested_profile_id, 'group_join_approved', 'normal', 'group', 'staff',
    caller_profile_id, '운영진', null, '그룹 가입 요청이 승인되었습니다.', p_group_id
  );
end;
$$;

ALTER FUNCTION "public"."approve_group_join_request"("p_group_id" "uuid", "p_request_id" "uuid") OWNER TO "postgres";



CREATE OR REPLACE FUNCTION "public"."convert_group_to_official"("p_group_id" "uuid", "p_eligibility" "public"."group_eligibility", "p_eligible_profile_types" "public"."profile_type"[], "p_eligible_cohorts" smallint[]) RETURNS TABLE("added_count" bigint, "removed_count" bigint)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  caller_profile_id bigint := private.require_app_admin();
  target_group public.groups;
  previous_member_ids bigint[];
  synced record;
  request record;
  recipient record;
begin
  -- 동기화가 잡는 잠금을 그룹 행보다 먼저 잡는다. 순서를 맞추지 않으면 프로필 동기화와 교착한다.
  perform private.lock_official_group_memberships();

  select group_record.* into target_group
  from public.groups as group_record
  where group_record.id = p_group_id
  for update;
  if target_group.id is null then
    raise exception 'group not found' using errcode = 'P0002';
  end if;

  -- 비공식 그룹에서 앱 관리자는 특별 권한이 없다. 앱 관리자를 운영진으로 들인 것을 소유자의 동의로
  -- 본다(§7.21).
  if not exists (
    select 1
    from public.group_memberships as membership
    where membership.group_id = p_group_id
      and membership.profile_id = caller_profile_id
      and membership.role in ('owner', 'admin')
  ) then
    raise exception 'group administrator required' using errcode = '42501';
  end if;
  if target_group.kind <> 'unofficial' then
    raise exception 'only unofficial groups can become official' using errcode = '55000';
  end if;
  -- 공식 전환은 공식 그룹을 새로 여는 것과 같다. 생성과 같이 교사 앱 관리자는 막는다(§7.1).
  if exists (
    select 1 from public.profiles as profile
    where profile.id = caller_profile_id and profile.type = 'teacher'
  ) then
    raise exception 'official group creation is not allowed' using errcode = '42501';
  end if;

  select coalesce(array_agg(membership.profile_id), '{}') into previous_member_ids
  from public.group_memberships as membership
  where membership.group_id = p_group_id;

  -- 같은 이름의 공식 그룹이 있으면 `groups_official_name_unique_idx`가 23505로 막는다.
  update public.groups as group_record
  set kind = 'official',
    visibility = null,
    join_method = null,
    audience_profile_types = null,
    eligibility = target.eligibility,
    eligible_profile_types = target.profile_types,
    eligible_cohorts = target.cohorts
  from private.normalize_group_eligibility(p_eligibility, p_eligible_profile_types, p_eligible_cohorts) as target
  where group_record.id = p_group_id;

  delete from private.group_invites as invite where invite.group_id = p_group_id;

  select * into synced from private.sync_official_group_members(p_group_id);

  -- 가입 대상 안 요청자는 동기화로 이미 자동 가입했다. 나머지에게는 거절로 알린다.
  for request in
    delete from public.group_join_requests as join_request
    where join_request.group_id = p_group_id
    returning join_request.id, join_request.profile_id
  loop
    if not exists (
      select 1 from public.group_memberships as membership
      where membership.group_id = p_group_id and membership.profile_id = request.profile_id
    ) then
      perform private.emit_notification(
        'group-join-rejected:' || request.id::text,
        request.profile_id, 'group_join_rejected', 'normal', 'group', 'staff',
        caller_profile_id, '운영진', null, '그룹 가입 요청이 거절되었습니다.', p_group_id
      );
    end if;
  end loop;

  -- 이번 전환으로 들어오거나 나간 사람은 자동 가입·제거 알림을 따로 받는다.
  for recipient in
    select membership.profile_id
    from public.group_memberships as membership
    where membership.group_id = p_group_id
      and membership.profile_id = any(previous_member_ids)
      and membership.profile_id <> caller_profile_id
  loop
    perform private.emit_notification(
      -- 다시 전환하면 새 알림이다. 같은 트랜잭션에서 오가도 겹치지 않게 매번 새 키를 쓴다.
      'group-kind:' || p_group_id::text || ':' || gen_random_uuid()::text || ':' || recipient.profile_id::text,
      recipient.profile_id, 'group_kind_changed', 'normal', 'group', 'staff',
      caller_profile_id, '운영진', null, '공식 그룹으로 전환되었습니다.', p_group_id
    );
  end loop;

  return query select synced.added_count, synced.removed_count;
end;
$$;

ALTER FUNCTION "public"."convert_group_to_official"("p_group_id" "uuid", "p_eligibility" "public"."group_eligibility", "p_eligible_profile_types" "public"."profile_type"[], "p_eligible_cohorts" smallint[]) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."convert_group_to_unofficial"("p_group_id" "uuid", "p_visibility" "public"."group_visibility", "p_join_method" "public"."group_join_method", "p_audience_profile_types" "public"."profile_type"[]) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  caller_profile_id bigint := private.require_app_admin();
  target_group public.groups;
  next_audience public.profile_type[];
  recipient record;
begin
  -- 프로필 동기화가 공식 그룹 멤버십을 건드리는 중일 수 있다. 같은 순서로 잠근다.
  perform private.lock_official_group_memberships();

  select group_record.* into target_group
  from public.groups as group_record
  where group_record.id = p_group_id
  for update;
  if target_group.id is null then
    raise exception 'group not found' using errcode = 'P0002';
  end if;
  if target_group.kind <> 'official' then
    raise exception 'only official groups can become unofficial' using errcode = '55000';
  end if;
  if p_visibility is null or p_join_method is null then
    raise exception 'visibility and joining method are required' using errcode = '22023';
  end if;
  next_audience := private.normalize_group_audience(p_visibility, p_join_method, p_audience_profile_types);

  -- 멤버십과 역할은 그대로 둔다. 앱 관리자의 관리자 역할도 이제 평범한 그룹 역할이다(§7.21).
  update public.groups as group_record
  set kind = 'unofficial',
    visibility = p_visibility,
    join_method = p_join_method,
    audience_profile_types = next_audience,
    eligibility = null,
    eligible_profile_types = null,
    eligible_cohorts = null
  where group_record.id = p_group_id;

  for recipient in
    select membership.profile_id
    from public.group_memberships as membership
    where membership.group_id = p_group_id
      and membership.profile_id <> caller_profile_id
  loop
    perform private.emit_notification(
      -- 다시 전환하면 새 알림이다. 같은 트랜잭션에서 오가도 겹치지 않게 매번 새 키를 쓴다.
      'group-kind:' || p_group_id::text || ':' || gen_random_uuid()::text || ':' || recipient.profile_id::text,
      recipient.profile_id, 'group_kind_changed', 'normal', 'group', 'staff',
      caller_profile_id, '운영진', null, '비공식 그룹으로 전환되었습니다.', p_group_id
    );
  end loop;
end;
$$;

ALTER FUNCTION "public"."convert_group_to_unofficial"("p_group_id" "uuid", "p_visibility" "public"."group_visibility", "p_join_method" "public"."group_join_method", "p_audience_profile_types" "public"."profile_type"[]) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."create_group"("p_kind" "public"."group_kind", "p_name" "text", "p_description" "text" DEFAULT ''::"text", "p_slug" "text" DEFAULT NULL::"text", "p_visibility" "public"."group_visibility" DEFAULT NULL::"public"."group_visibility", "p_join_method" "public"."group_join_method" DEFAULT NULL::"public"."group_join_method", "p_audience_profile_types" "public"."profile_type"[] DEFAULT NULL::"public"."profile_type"[], "p_eligibility" "public"."group_eligibility" DEFAULT NULL::"public"."group_eligibility", "p_eligible_profile_types" "public"."profile_type"[] DEFAULT NULL::"public"."profile_type"[], "p_eligible_cohorts" smallint[] DEFAULT NULL::smallint[], "p_default_notification_level" "public"."group_notification_level" DEFAULT 'all'::"public"."group_notification_level", "p_identity_policy" "public"."group_identity_policy" DEFAULT 'optional_anonymous'::"public"."group_identity_policy", "p_posting_policy" "public"."group_posting_policy" DEFAULT 'members'::"public"."group_posting_policy", "p_hide_staff_roles" boolean DEFAULT false) RETURNS TABLE("group_id" "uuid", "slug" "text")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  caller_profile public.profiles;
  chosen_visibility public.group_visibility;
  chosen_join_method public.group_join_method;
  chosen_audience public.profile_type[];
  chosen_eligibility public.group_eligibility;
  chosen_eligible_types public.profile_type[];
  chosen_eligible_cohorts smallint[];
  custom_slug text := nullif(lower(btrim(p_slug)), '');
  chosen_slug text;
  created_group_id uuid := gen_random_uuid();
begin
  if auth.uid() is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;

  select profile.*
  into caller_profile
  from public.profiles as profile
  where profile.auth_user_id = auth.uid()
    and profile.status = 'accepted'
    and profile.deleted_at is null
    and not private.profile_suspended(profile.id);

  if caller_profile.id is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;
  if p_kind = 'official'
    and (caller_profile.role <> 'admin' or caller_profile.type = 'teacher') then
    raise exception 'official group creation is not allowed' using errcode = '42501';
  end if;

  if p_kind = 'official' then
    -- 공식 그룹은 자동 가입만 있어 공개 여부와 가입 방식을 받지 않는다(§7.1).
    if p_visibility is not null or p_join_method is not null or p_audience_profile_types is not null then
      raise exception 'official groups have no visibility or joining method' using errcode = '22023';
    end if;
    select target.eligibility, target.profile_types, target.cohorts
    into chosen_eligibility, chosen_eligible_types, chosen_eligible_cohorts
    -- 대상을 아무것도 넘기지 않았을 때만 재학생을 기본으로 쓴다. 유형이나 기수만 넘기면 종류가 없어
    -- 거절한다. 조용히 재학생으로 바꾸면 의도와 다른 사람들이 자동 가입된다.
    from private.normalize_group_eligibility(
      case
        when p_eligibility is null and p_eligible_profile_types is null and p_eligible_cohorts is null
          then 'profile_types'::public.group_eligibility
        else p_eligibility
      end,
      case
        when p_eligibility is null and p_eligible_profile_types is null and p_eligible_cohorts is null
          then array['student']::public.profile_type[]
        else p_eligible_profile_types
      end,
      p_eligible_cohorts
    ) as target;
  else
    if p_eligibility is not null or p_eligible_profile_types is not null or p_eligible_cohorts is not null then
      raise exception 'unofficial groups have no eligibility target' using errcode = '22023';
    end if;
    chosen_visibility := coalesce(p_visibility, 'private');
    chosen_join_method := coalesce(p_join_method, 'approval');
    chosen_audience := private.normalize_group_audience(chosen_visibility, chosen_join_method, p_audience_profile_types);
  end if;

  -- 비공개 그룹의 임의 주소는 그룹 링크를 아는 사람만 그룹을 찾게 하는 역할도 한다(§7.7).
  if chosen_visibility = 'private' and custom_slug is not null then
    raise exception 'private groups cannot use a custom slug' using errcode = '22023';
  end if;

  chosen_slug := coalesce(custom_slug, encode(extensions.gen_random_bytes(7), 'hex'));

  insert into public.groups (
    id, slug, slug_is_custom, kind, name, description, visibility, join_method,
    audience_profile_types, eligibility, eligible_profile_types, eligible_cohorts,
    default_notification_level, identity_policy, posting_policy, hide_staff_roles, created_by
  ) values (
    created_group_id,
    chosen_slug,
    custom_slug is not null,
    p_kind,
    btrim(p_name),
    btrim(coalesce(p_description, '')),
    chosen_visibility,
    chosen_join_method,
    chosen_audience,
    chosen_eligibility,
    chosen_eligible_types,
    chosen_eligible_cohorts,
    coalesce(p_default_notification_level, 'all'),
    p_identity_policy,
    p_posting_policy,
    p_hide_staff_roles,
    caller_profile.id
  );

  return query select created_group_id, chosen_slug;
end;
$$;

ALTER FUNCTION "public"."create_group"("p_kind" "public"."group_kind", "p_name" "text", "p_description" "text", "p_slug" "text", "p_visibility" "public"."group_visibility", "p_join_method" "public"."group_join_method", "p_audience_profile_types" "public"."profile_type"[], "p_eligibility" "public"."group_eligibility", "p_eligible_profile_types" "public"."profile_type"[], "p_eligible_cohorts" smallint[], "p_default_notification_level" "public"."group_notification_level", "p_identity_policy" "public"."group_identity_policy", "p_posting_policy" "public"."group_posting_policy", "p_hide_staff_roles" boolean) OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";

CREATE OR REPLACE FUNCTION "public"."delete_group"("p_group_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  caller_profile_id bigint := private.current_profile_id();
  target_group public.groups;
  recipient record;
begin
  if auth.uid() is null or caller_profile_id is null then
    raise exception 'group owner required' using errcode = '42501';
  end if;

  select group_record.* into target_group
  from public.groups as group_record
  where group_record.id = p_group_id
  for update;
  if target_group.id is null then
    raise exception 'group not found' using errcode = 'P0002';
  end if;

  -- 공식 그룹은 일반 그룹 운영 권한과 분리한다. 앱 관리자는 소유자·멤버십과 무관하게 학교
  -- 공간을 정리할 수 있지만, 비공식 그룹은 계속 소유자만 지운다.
  if target_group.kind = 'official' then
    perform private.require_app_admin();
  elsif not exists (
    select 1
    from public.group_memberships as membership
    where membership.group_id = p_group_id
      and membership.profile_id = caller_profile_id
      and membership.role = 'owner'
  ) then
    raise exception 'group owner required' using errcode = '42501';
  end if;

  -- 그룹의 게시물은 첨부·댓글·반응과 함께 즉시 사라진다(삭제 및 보존 정책 §5.2).
  perform private.purge_posts(array(
    select post.id from public.posts as post where post.group_id = p_group_id
  ));

  -- 그룹을 가리키던 알림은 갈 곳이 없다. 삭제 알림을 새로 보내기 전에 걷어낸다.
  delete from public.notifications where group_id = p_group_id;

  -- 삭제 알림만 이름을 제목에 싣는다. 행이 사라진 뒤에는 그룹 이름을 조회할 수 없고, 알림함은
  -- `notifications.group_id`로 이름을 붙이기 때문이다. 게시물 운영 조치 알림이 제목을 싣는 것과
  -- 같은 이유다. 트리거가 아니라 여기서 보내는 것도 UPDATE 가 아니라 DELETE 이기 때문이다.
  for recipient in
    select membership.profile_id
    from public.group_memberships as membership
    where membership.group_id = p_group_id
      and membership.profile_id <> caller_profile_id
  loop
    perform private.emit_notification(
      'group-deleted:' || p_group_id::text || ':' || recipient.profile_id::text,
      recipient.profile_id, 'group_deleted', 'high', 'group', 'staff',
      caller_profile_id, '운영진', null,
      '“' || target_group.name || '” 그룹이 영구 삭제되었습니다.'
    );
  end loop;

  -- 미디어 경로를 큐로 옮긴 뒤 그룹을 지운다. 멤버십·가입 요청·초대·카테고리·미디어 행은 모두
  -- 외래 키 CASCADE로 함께 사라진다.
  insert into private.storage_cleanup_queue as queue (bucket, object_path, reason)
  select 'group-media', media.object_path, 'group_media'
  from public.group_media_objects as media
  where media.group_id = p_group_id
  on conflict (bucket, object_path) do update
    set dry_run = queue.dry_run and excluded.dry_run;

  delete from public.groups where id = p_group_id;

  perform private.invoke_storage_cleanup(p_quiet => true);
end;
$$;

ALTER FUNCTION "public"."delete_group"("p_group_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."discover_groups"("p_query" "text" DEFAULT ''::"text", "p_include_joined" boolean DEFAULT false, "p_after_rank" smallint DEFAULT NULL::smallint, "p_after_member_count" bigint DEFAULT NULL::bigint, "p_after_id" "uuid" DEFAULT NULL::"uuid", "p_limit" integer DEFAULT 13) RETURNS TABLE("group_id" "uuid", "slug" "text", "name" "text", "description" "text", "join_method" "public"."group_join_method", "identity_policy" "public"."group_identity_policy", "icon_path" "text", "cover_path" "text", "member_count" bigint, "membership_state" "text", "member_role" "public"."group_member_role", "requested_at" timestamp with time zone, "sort_rank" smallint)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  caller_profile public.profiles;
  normalized_query text := lower(
    regexp_replace(btrim(coalesce(p_query, '')), '[[:space:]]+', '', 'g')
  );
  cursor_field_count integer := pg_catalog.num_nonnulls(
    p_after_rank,
    p_after_member_count,
    p_after_id
  );
begin
  if cursor_field_count not in (0, 3) then
    raise exception 'all discovery cursor fields are required'
      using errcode = '22023';
  end if;

  select profile.*
  into caller_profile
  from public.profiles as profile
  where profile.auth_user_id = auth.uid()
    and profile.status = 'accepted'
    and profile.deleted_at is null
    and not private.profile_suspended(profile.id);

  if caller_profile.id is null then
    raise exception 'group discovery is not allowed' using errcode = '42501';
  end if;

  return query
  with ranked_groups as (
    select
      group_record.id as group_id,
      group_record.slug,
      group_record.name,
      group_record.description,
      group_record.join_method,
      group_record.identity_policy,
      group_record.icon_path,
      group_record.cover_path,
      group_record.member_count,
      case
        when membership.profile_id is not null then 'member'
        when join_request.profile_id is not null then 'requested'
        else 'none'
      end as membership_state,
      membership.role as member_role,
      join_request.requested_at,
      case
        when normalized_query = '' then 0
        when group_record.search_name = normalized_query then 0
        when group_record.search_name like normalized_query || '%' then 1
        else 2
      end::smallint as sort_rank
    from public.groups as group_record
    left join public.group_memberships as membership
      on membership.group_id = group_record.id
      and membership.profile_id = caller_profile.id
    left join public.group_join_requests as join_request
      on join_request.group_id = group_record.id
      and join_request.profile_id = caller_profile.id
    where group_record.kind = 'unofficial'
      and group_record.visibility = 'public'
      and caller_profile.type = any(group_record.audience_profile_types)
      and (p_include_joined or membership.profile_id is null)
      and (
        normalized_query = ''
        or group_record.search_name like '%' || normalized_query || '%'
      )
  )
  select ranked_group.*
  from ranked_groups as ranked_group
  where p_after_rank is null
    or ranked_group.sort_rank > p_after_rank
    or (
      ranked_group.sort_rank = p_after_rank
      and ranked_group.member_count < p_after_member_count
    )
    or (
      ranked_group.sort_rank = p_after_rank
      and ranked_group.member_count = p_after_member_count
      and ranked_group.group_id > p_after_id
    )
  order by
    ranked_group.sort_rank,
    ranked_group.member_count desc,
    ranked_group.group_id
  limit least(greatest(coalesce(p_limit, 13), 1), 50);
end;
$$;

ALTER FUNCTION "public"."discover_groups"("p_query" "text", "p_include_joined" boolean, "p_after_rank" smallint, "p_after_member_count" bigint, "p_after_id" "uuid", "p_limit" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."finalize_group_media"("p_media_id" "uuid") RETURNS "text"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  media public.group_media_objects;
  object_record storage.objects;
  previous_path text;
begin
  select item.* into media
  from public.group_media_objects as item
  where item.id = p_media_id
  for update;

  if media.id is null or not private.can_manage_group(media.group_id) then
    raise exception 'group administrator required' using errcode = '42501';
  end if;
  if media.status <> 'pending' then
    raise exception 'group media is not pending' using errcode = '55000';
  end if;

  select object.* into object_record
  from storage.objects as object
  where object.bucket_id = 'group-media'
    and object.name = media.object_path;

  if object_record.id is null then
    raise exception 'uploaded object not found' using errcode = 'P0002';
  end if;
  if object_record.owner_id is distinct from auth.uid()::text then
    raise exception 'uploaded object owner does not match' using errcode = '42501';
  end if;
  if nullif(object_record.metadata ->> 'size', '')::bigint is distinct from media.size_bytes
    or object_record.metadata ->> 'mimetype' is distinct from 'image/webp' then
    raise exception 'uploaded object metadata does not match' using errcode = '22023';
  end if;

  if media.slot = 'icon' then
    select icon_path into previous_path from public.groups where id = media.group_id for update;
    update public.groups set icon_path = media.object_path where id = media.group_id;
  else
    select cover_path into previous_path from public.groups where id = media.group_id for update;
    update public.groups set cover_path = media.object_path where id = media.group_id;
  end if;

  update public.group_media_objects
  set status = 'ready', ready_at = now()
  where id = media.id;

  if previous_path is not null and previous_path <> media.object_path then
    update public.group_media_objects
    set status = 'deleted', deleted_at = now()
    where object_path = previous_path and status = 'ready';
  end if;

  return media.object_path;
end;
$$;

ALTER FUNCTION "public"."finalize_group_media"("p_media_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_group_invite"("p_group_id" "uuid") RETURNS TABLE("token" "text", "expires_at" timestamp with time zone, "allowed_profile_types" "public"."profile_type"[])
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  perform private.assert_group_invite_manager(p_group_id);

  return query
  select invite.token, invite.expires_at, invite.allowed_profile_types
  from private.group_invites as invite
  where invite.group_id = p_group_id
    and invite.expires_at > now();
end;
$$;

ALTER FUNCTION "public"."get_group_invite"("p_group_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_group_invite_preview"("p_token" "text") RETURNS TABLE("group_id" "uuid", "slug" "text", "name" "text", "description" "text", "visibility" "public"."group_visibility", "join_method" "public"."group_join_method", "identity_policy" "public"."group_identity_policy", "posting_policy" "public"."group_posting_policy", "member_count" bigint, "expires_at" timestamp with time zone, "already_member" boolean, "allowed_profile_types" "public"."profile_type"[], "profile_type_allowed" boolean)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  caller_profile_id bigint := private.current_profile_id();
  caller_profile_type public.profile_type;
begin
  if caller_profile_id is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;

  select profile.type
  into caller_profile_type
  from public.profiles as profile
  where profile.id = caller_profile_id;

  return query
  select
    group_record.id,
    group_record.slug,
    group_record.name,
    group_record.description,
    group_record.visibility,
    group_record.join_method,
    group_record.identity_policy,
    group_record.posting_policy,
    group_record.member_count,
    invite.expires_at,
    exists (
      select 1
      from public.group_memberships as membership
      where membership.group_id = group_record.id
        and membership.profile_id = caller_profile_id
    ),
    invite.allowed_profile_types,
    caller_profile_type = any(invite.allowed_profile_types)
  from private.group_invites as invite
  join public.groups as group_record on group_record.id = invite.group_id
  where invite.token = p_token
    and invite.expires_at > now()
    and group_record.kind = 'unofficial';
end;
$$;

ALTER FUNCTION "public"."get_group_invite_preview"("p_token" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_group_link_preview"("p_slug" "text") RETURNS TABLE("group_id" "uuid", "slug" "text", "name" "text", "description" "text", "visibility" "public"."group_visibility", "join_method" "public"."group_join_method", "identity_policy" "public"."group_identity_policy", "posting_policy" "public"."group_posting_policy", "member_count" bigint, "requested_at" timestamp with time zone, "audience_profile_types" "public"."profile_type"[], "audience_allowed" boolean)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  caller_profile_id bigint := private.current_profile_id();
  caller_profile_type public.profile_type;
begin
  if caller_profile_id is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;

  select profile.type into caller_profile_type
  from public.profiles as profile
  where profile.id = caller_profile_id;

  -- RLS로 보이지 않는 비공식 그룹을 주소로 연 비멤버에게 줄 수 있는 만큼만 준다(§7.4, §7.5).
  -- 비공개 그룹은 초대 미리보기와 같은 정보를, 공개 대상 밖의 공개 그룹은 공개 대상만 준다.
  -- 이미지와 명부는 주지 않는다. 공식 그룹은 가입 대상 밖이면 아무것도 주지 않는다(§7.1).
  return query
  select
    group_record.id,
    group_record.slug,
    case when allowed then group_record.name end,
    case when allowed then group_record.description end,
    group_record.visibility,
    case when allowed then group_record.join_method end,
    case when allowed then group_record.identity_policy end,
    case when allowed then group_record.posting_policy end,
    case when allowed then group_record.member_count end,
    join_request.requested_at,
    group_record.audience_profile_types,
    allowed
  from public.groups as group_record
  cross join lateral (
    select group_record.visibility = 'private'
      or caller_profile_type = any(group_record.audience_profile_types) as allowed
  ) as audience
  left join public.group_join_requests as join_request
    on join_request.group_id = group_record.id
    and join_request.profile_id = caller_profile_id
  where group_record.slug = p_slug
    and group_record.kind = 'unofficial'
    and not private.is_group_member(group_record.id)
    and (group_record.visibility = 'private' or not audience.allowed);
end;
$$;

ALTER FUNCTION "public"."get_group_link_preview"("p_slug" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."issue_group_invite"("p_group_id" "uuid", "p_hours" integer DEFAULT 24, "p_allowed_profile_types" "public"."profile_type"[] DEFAULT ARRAY['student'::"public"."profile_type", 'alumni'::"public"."profile_type", 'teacher'::"public"."profile_type"]) RETURNS TABLE("token" "text", "expires_at" timestamp with time zone, "allowed_profile_types" "public"."profile_type"[])
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  new_token text := encode(extensions.gen_random_bytes(16), 'hex');
  normalized_profile_types public.profile_type[];
begin
  perform private.assert_group_invite_manager(p_group_id);

  if p_hours is null or p_hours < 1 or p_hours > 336 then
    raise exception 'invite lifetime must be between 1 and 336 hours'
      using errcode = '22023';
  end if;

  if p_allowed_profile_types is null
    or cardinality(p_allowed_profile_types) = 0
    or array_position(p_allowed_profile_types, null) is not null then
    raise exception 'invite must allow at least one profile type'
      using errcode = '22023';
  end if;

  select array_agg(profile_type order by profile_type)
  into normalized_profile_types
  from (
    select distinct profile_type
    from unnest(p_allowed_profile_types) as allowed(profile_type)
  ) as normalized;

  return query
  insert into private.group_invites as invite (
    group_id, token, created_by, created_at, expires_at, allowed_profile_types
  )
  values (
    p_group_id,
    new_token,
    private.current_profile_id(),
    now(),
    now() + make_interval(hours => p_hours),
    normalized_profile_types
  )
  on conflict (group_id) do update
  set token = excluded.token,
    created_by = excluded.created_by,
    created_at = excluded.created_at,
    expires_at = excluded.expires_at,
    allowed_profile_types = excluded.allowed_profile_types
  returning invite.token, invite.expires_at, invite.allowed_profile_types;
end;
$$;

ALTER FUNCTION "public"."issue_group_invite"("p_group_id" "uuid", "p_hours" integer, "p_allowed_profile_types" "public"."profile_type"[]) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."list_group_join_requests"("p_group_id" "uuid") RETURNS TABLE("request_id" "uuid", "pub_id" "text", "name" "text", "cohort" smallint, "is_returning_student" boolean, "avatar_path" "text", "requested_at" timestamp with time zone)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  caller_profile_id bigint := private.current_profile_id();
begin
  if auth.uid() is null or caller_profile_id is null or not exists (
    select 1 from public.group_memberships as caller_membership
    where caller_membership.group_id = p_group_id
      and caller_membership.profile_id = caller_profile_id
      and caller_membership.role in ('owner', 'admin')
  ) then
    raise exception 'group administrator required' using errcode = '42501';
  end if;

  return query
  select join_request.id, profile.pub_id, profile.name, profile.cohort,
    profile.is_returning_student, profile.avatar_path, join_request.requested_at
  from public.group_join_requests as join_request
  join public.profiles as profile on profile.id = join_request.profile_id
  where join_request.group_id = p_group_id
  order by join_request.requested_at, join_request.id;
end;
$$;

ALTER FUNCTION "public"."list_group_join_requests"("p_group_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."list_group_members"("p_group_id" "uuid", "p_query" "text" DEFAULT ''::"text", "p_after_role" "public"."group_member_role" DEFAULT NULL::"public"."group_member_role", "p_after_joined_at" timestamp with time zone DEFAULT NULL::timestamp with time zone, "p_after_membership_id" "uuid" DEFAULT NULL::"uuid", "p_limit" integer DEFAULT 30) RETURNS TABLE("membership_id" "uuid", "pub_id" "text", "name" "text", "cohort" smallint, "is_returning_student" boolean, "avatar_path" "text", "role" "public"."group_member_role", "joined_at" timestamp with time zone, "role_locked" boolean)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  caller_profile_id bigint := private.current_profile_id();
  query_text text := btrim(coalesce(p_query, ''));
  caller_role public.group_member_role;
  roles_visible boolean;
  official boolean;
begin
  if auth.uid() is null or caller_profile_id is null then
    raise exception 'group membership required' using errcode = '42501';
  end if;
  if p_limit not between 1 and 100 then
    raise exception 'member page limit must be between 1 and 100' using errcode = '22023';
  end if;
  if (p_after_role is null) <> (p_after_joined_at is null)
    or (p_after_role is null) <> (p_after_membership_id is null) then
    raise exception 'member cursor must be complete' using errcode = '22023';
  end if;
  select caller_membership.role,
    not group_record.hide_staff_roles
      or caller_membership.role in ('owner', 'admin'),
    group_record.kind = 'official'
  into caller_role, roles_visible, official
  from public.groups as group_record
  join public.group_memberships as caller_membership
    on caller_membership.group_id = group_record.id
   and caller_membership.profile_id = caller_profile_id
  where group_record.id = p_group_id;

  if caller_role is null then
    raise exception 'group membership required' using errcode = '42501';
  end if;

  return query
  select membership.id, profile.pub_id, profile.name, profile.cohort,
    profile.is_returning_student, profile.avatar_path,
    case when roles_visible then membership.role else 'member'::public.group_member_role end,
    membership.joined_at,
    -- 공식 그룹에서 앱 관리자의 역할은 바꿀 수 없다(ADR-0004). 역할을 관리하는 사람에게만 알린다.
    official and caller_role in ('owner', 'admin') and profile.role = 'admin'
  from public.group_memberships as membership
  join public.profiles as profile on profile.id = membership.profile_id
  where membership.group_id = p_group_id
    and (
      query_text = ''
      -- 명부가 복학생을 n.5기로 보여 주므로 검색도 표시값을 기준으로 한다.
      -- 표시값은 저장된 기수를 접두사로 포함하므로 '20'은 20기와 20.5기를 모두 찾는다.
      or (
        profile.cohort
          + case when profile.is_returning_student then 0.5 else 0 end
      )::text like '%' || query_text || '%'
      or profile.name ilike '%' || query_text || '%'
    )
    and (
      p_after_role is null
      or (
        roles_visible
        and (membership.role, membership.joined_at, membership.id)
          > (p_after_role, p_after_joined_at, p_after_membership_id)
      )
      or (
        not roles_visible
        and (membership.joined_at, membership.id)
          > (p_after_joined_at, p_after_membership_id)
      )
    )
  order by
    case when roles_visible then membership.role else 'member'::public.group_member_role end,
    membership.joined_at,
    membership.id
  limit p_limit;
end;
$$;

ALTER FUNCTION "public"."list_group_members"("p_group_id" "uuid", "p_query" "text", "p_after_role" "public"."group_member_role", "p_after_joined_at" timestamp with time zone, "p_after_membership_id" "uuid", "p_limit" integer) OWNER TO "postgres";

-- 멘션 후보 목록(기능 명세 §8.14). 명부(`list_group_members`)와 정렬이 다르다 -- 명부는 그룹
-- 역할 순이지만 여기서는 선생님을 먼저, 그다음 최근 기수부터 보여준다. 부를 일이 잦은 순서다.
-- 명부 RPC에 정렬 인자를 얹지 않고 따로 둔 것은 반환 모양도 다르기 때문이다: 화면이 기수를
-- 함께 보여주므로 `type`이 필요하고, 커서 페이지네이션은 필요 없다.
CREATE OR REPLACE FUNCTION "public"."search_group_mention_candidates"("p_group_id" "uuid", "p_query" "text" DEFAULT ''::"text", "p_limit" integer DEFAULT 30) RETURNS TABLE("pub_id" "text", "name" "text", "cohort" smallint, "is_returning_student" boolean, "profile_type" "public"."profile_type", "avatar_path" "text")
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  caller_profile_id bigint := private.current_profile_id();
  query_text text := btrim(coalesce(p_query, ''));
begin
  if auth.uid() is null or caller_profile_id is null then
    raise exception 'group membership required' using errcode = '42501';
  end if;
  if p_limit not between 1 and 50 then
    raise exception 'mention candidate limit must be between 1 and 50' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.group_memberships as caller_membership
    where caller_membership.group_id = p_group_id
      and caller_membership.profile_id = caller_profile_id
  ) then
    raise exception 'group membership required' using errcode = '42501';
  end if;

  return query
  select profile.pub_id, profile.name, profile.cohort,
    profile.is_returning_student, profile.type, profile.avatar_path
  from public.group_memberships as membership
  join public.profiles as profile on profile.id = membership.profile_id
  where membership.group_id = p_group_id
    -- 자기 자신도 후보에 둔다("저와 ○○님이 맡습니다"). 자기 멘션은 알림을 보내지 않는다.
    and profile.status = 'accepted'
    and profile.deleted_at is null
    and (
      query_text = ''
      or profile.name ilike '%' || query_text || '%'
      -- 명부와 같은 규칙으로 표시값을 검색한다. 복학생은 n.5기로 보이므로 '20'이 20기와
      -- 20.5기를 함께 찾는다.
      or (
        profile.cohort + case when profile.is_returning_student then 0.5 else 0 end
      )::text like '%' || query_text || '%'
      -- 선생님은 기수가 없어 화면에 '선생님'으로 나온다. 보이는 대로 검색되어야 한다.
      or (profile.type = 'teacher' and '선생님' like '%' || query_text || '%')
    )
  order by
    case when profile.type = 'teacher' then 0 else 1 end,
    (profile.cohort + case when profile.is_returning_student then 0.5 else 0 end)
      desc nulls last,
    profile.name,
    profile.id
  limit p_limit;
end;
$$;

ALTER FUNCTION "public"."search_group_mention_candidates"("p_group_id" "uuid", "p_query" "text", "p_limit" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."prepare_group_media"("p_group_id" "uuid", "p_slot" "public"."group_media_slot", "p_size_bytes" bigint, "p_width" integer, "p_height" integer) RETURNS TABLE("media_id" "uuid", "object_path" "text")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  created_id uuid := gen_random_uuid();
begin
  if not private.can_manage_group(p_group_id) then
    raise exception 'group administrator required' using errcode = '42501';
  end if;

  insert into public.group_media_objects (
    id, group_id, slot, object_path, size_bytes, width, height
  ) values (
    created_id,
    p_group_id,
    p_slot,
    p_group_id::text || '/' || p_slot::text || '/' || created_id::text,
    p_size_bytes,
    p_width,
    p_height
  );

  return query select created_id,
    p_group_id::text || '/' || p_slot::text || '/' || created_id::text;
end;
$$;

ALTER FUNCTION "public"."prepare_group_media"("p_group_id" "uuid", "p_slot" "public"."group_media_slot", "p_size_bytes" bigint, "p_width" integer, "p_height" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."reject_group_join_request"("p_group_id" "uuid", "p_request_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  caller_profile_id bigint := private.current_profile_id();
  requested_profile_id bigint;
begin
  if auth.uid() is null or caller_profile_id is null then
    raise exception 'group administrator required' using errcode = '42501';
  end if;

  perform 1 from public.groups where id = p_group_id for update;

  if not exists (
    select 1
    from public.group_memberships as caller_membership
    where caller_membership.group_id = p_group_id
      and caller_membership.profile_id = caller_profile_id
      and caller_membership.role in ('owner', 'admin')
  ) then
    raise exception 'group administrator required' using errcode = '42501';
  end if;

  delete from public.group_join_requests as join_request
  where join_request.group_id = p_group_id
    and join_request.id = p_request_id
  returning join_request.profile_id into requested_profile_id;

  if not found then
    raise exception 'join request not found' using errcode = 'P0002';
  end if;

  perform private.emit_notification(
    'group-join-rejected:' || p_request_id::text,
    requested_profile_id, 'group_join_rejected', 'normal', 'group', 'staff',
    caller_profile_id, '운영진', null, '그룹 가입 요청이 거절되었습니다.', p_group_id
  );
end;
$$;

ALTER FUNCTION "public"."reject_group_join_request"("p_group_id" "uuid", "p_request_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."remove_group_media"("p_group_id" "uuid", "p_slot" "public"."group_media_slot") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  previous_path text;
begin
  if not private.can_manage_group(p_group_id) then
    raise exception 'group administrator required' using errcode = '42501';
  end if;

  if p_slot = 'icon' then
    select icon_path into previous_path from public.groups where id = p_group_id for update;
    update public.groups set icon_path = null where id = p_group_id;
  else
    select cover_path into previous_path from public.groups where id = p_group_id for update;
    update public.groups set cover_path = null where id = p_group_id;
  end if;

  if previous_path is not null then
    update public.group_media_objects
    set status = 'deleted', deleted_at = now()
    where object_path = previous_path and status = 'ready';
  end if;
end;
$$;

ALTER FUNCTION "public"."remove_group_media"("p_group_id" "uuid", "p_slot" "public"."group_media_slot") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."revoke_group_invite"("p_group_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  perform private.assert_group_invite_manager(p_group_id);

  delete from private.group_invites as invite
  where invite.group_id = p_group_id;
end;
$$;

ALTER FUNCTION "public"."revoke_group_invite"("p_group_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."transfer_group_ownership"("p_group_id" "uuid", "p_target_membership_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  caller_profile_id bigint := private.current_profile_id();
  owner_membership_id uuid;
  target_role public.group_member_role;
  target_profile_id bigint;
begin
  if auth.uid() is null or caller_profile_id is null then
    raise exception 'group owner required' using errcode = '42501';
  end if;

  -- 공식 그룹은 이전 뒤 멤버십을 동기화한다. 동기화 잠금을 그룹 행보다 먼저 잡아 프로필 동기화와
  -- 잠금 순서를 맞춘다. 행을 기다리는 사이 공식으로 전환될 수 있어(§7.21) 종류와 관계없이 잡는다.
  perform private.lock_official_group_memberships();

  perform 1 from public.groups where id = p_group_id for update;

  select membership.id
  into owner_membership_id
  from public.group_memberships as membership
  where membership.group_id = p_group_id
    and membership.profile_id = caller_profile_id
    and membership.role = 'owner'
  for update;

  select membership.role, membership.profile_id
  into target_role, target_profile_id
  from public.group_memberships as membership
  where membership.group_id = p_group_id
    and membership.id = p_target_membership_id
  for update;

  if owner_membership_id is null or target_role is distinct from 'admin' then
    raise exception 'ownership can only be transferred to an administrator'
      using errcode = '42501';
  end if;

  update public.group_memberships
  set role = 'admin'
  where id = owner_membership_id;

  update public.group_memberships
  set role = 'owner'
  where id = p_target_membership_id;

  perform private.emit_notification(
    'group-ownership:' || p_group_id::text || ':' || txid_current()::text || ':new',
    target_profile_id, 'group_ownership_transferred', 'high', 'group', 'staff',
    caller_profile_id, '운영진', null, '그룹 소유권을 이전받았습니다.', p_group_id
  );
  perform private.emit_notification(
    'group-ownership:' || p_group_id::text || ':' || txid_current()::text || ':old',
    caller_profile_id, 'group_ownership_transferred', 'high', 'group', 'staff',
    target_profile_id, '운영진', null, '그룹 소유권이 이전되었습니다.', p_group_id
  );

  -- 공식 그룹에서 대상 밖에 남는 것은 소유자뿐이다(앱 관리자는 늘 대상이다). 소유권을 넘긴 사람이
  -- 대상 밖이면 여기서 빠진다(§7.1).
  if exists (select 1 from public.groups where id = p_group_id and kind = 'official') then
    perform private.sync_official_group_members(p_group_id);
  end if;
end;
$$;

ALTER FUNCTION "public"."transfer_group_ownership"("p_group_id" "uuid", "p_target_membership_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_group_member_role"("p_group_id" "uuid", "p_membership_id" "uuid", "p_role" "public"."group_member_role") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  caller_profile_id bigint := private.current_profile_id();
  caller_role public.group_member_role;
  target_role public.group_member_role;
  target_profile_id bigint;
begin
  if auth.uid() is null or caller_profile_id is null or p_role = 'owner' then
    raise exception 'role change is not allowed' using errcode = '42501';
  end if;

  select membership.role
  into caller_role
  from public.group_memberships as membership
  where membership.group_id = p_group_id
    and membership.profile_id = caller_profile_id
  for update;

  select membership.role, membership.profile_id
  into target_role, target_profile_id
  from public.group_memberships as membership
  where membership.group_id = p_group_id
    and membership.id = p_membership_id
  for update;

  if caller_role not in ('owner', 'admin') or target_role is null or target_role = 'owner' then
    raise exception 'role change is not allowed' using errcode = '42501';
  end if;

  -- 공식 그룹에서 앱 관리자의 관리자 역할은 앱 관리자 권한에서 나온다. 바꿔도 그 그룹의 다음
  -- 동기화가 되돌리므로 처음부터 바꾸지 못하게 한다(ADR-0004).
  if exists (
    select 1
    from public.groups as group_record, public.profiles as profile
    where group_record.id = p_group_id
      and group_record.kind = 'official'
      and profile.id = target_profile_id
      and profile.role = 'admin'
  ) then
    raise exception 'app administrators keep their official group role' using errcode = '42501';
  end if;

  if p_role = 'admin' and caller_role <> 'owner' then
    raise exception 'only the owner can appoint an administrator' using errcode = '42501';
  end if;

  if target_role = 'admin' and caller_role <> 'owner' then
    raise exception 'only the owner can change an administrator' using errcode = '42501';
  end if;

  update public.group_memberships
  set role = p_role
  where group_id = p_group_id
    and id = p_membership_id;

  if target_role is distinct from p_role then
    perform private.emit_notification(
      'group-role:' || p_membership_id::text || ':' || txid_current()::text,
      target_profile_id, 'group_role_changed', 'normal', 'group', 'staff',
      caller_profile_id, '운영진', null, '그룹 역할이 변경되었습니다.', p_group_id
    );
  end if;
end;
$$;

ALTER FUNCTION "public"."update_group_member_role"("p_group_id" "uuid", "p_membership_id" "uuid", "p_role" "public"."group_member_role") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_group_settings"("p_group_id" "uuid", "p_name" "text", "p_description" "text", "p_visibility" "public"."group_visibility", "p_join_method" "public"."group_join_method", "p_audience_profile_types" "public"."profile_type"[], "p_default_notification_level" "public"."group_notification_level", "p_identity_policy" "public"."group_identity_policy", "p_posting_policy" "public"."group_posting_policy", "p_hide_staff_roles" boolean) RETURNS TABLE("name" "text", "description" "text", "visibility" "public"."group_visibility", "join_method" "public"."group_join_method", "audience_profile_types" "public"."profile_type"[], "default_notification_level" "public"."group_notification_level", "identity_policy" "public"."group_identity_policy", "posting_policy" "public"."group_posting_policy", "hide_staff_roles" boolean, "updated_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  caller_profile_id bigint := private.current_profile_id();
  current_group public.groups%rowtype;
  next_audience public.profile_type[];
begin
  if auth.uid() is null or caller_profile_id is null then
    raise exception 'group administrator required' using errcode = '42501';
  end if;
  select group_record.* into current_group
  from public.groups as group_record
  where group_record.id = p_group_id
  for update;
  if not exists (
    select 1 from public.group_memberships as caller_membership
    where caller_membership.group_id = p_group_id
      and caller_membership.profile_id = caller_profile_id
      and caller_membership.role in ('owner', 'admin')
  ) then
    raise exception 'group administrator required' using errcode = '42501';
  end if;
  if p_default_notification_level is null then
    raise exception 'notification default is required' using errcode = '22023';
  end if;

  if current_group.kind = 'official' then
    -- 가입 대상은 앱 관리자만 `update_official_group_eligibility`로 바꾼다(§7.14).
    if p_visibility is not null or p_join_method is not null or p_audience_profile_types is not null then
      raise exception 'official groups have no visibility or joining method' using errcode = '22023';
    end if;
  else
    if p_visibility is null or p_join_method is null then
      raise exception 'visibility and joining method are required' using errcode = '22023';
    end if;
    next_audience := private.normalize_group_audience(p_visibility, p_join_method, p_audience_profile_types);
    if current_group.visibility = 'public' and p_visibility = 'private' then
      raise exception 'public groups cannot become private' using errcode = '55000';
    end if;
    if current_group.join_method = 'approval' and p_join_method = 'open' and exists (
      select 1 from public.group_join_requests as join_request
      where join_request.group_id = p_group_id
    ) then
      raise exception 'pending join requests must be resolved first' using errcode = '55000';
    end if;
  end if;

  return query
  update public.groups as group_record
  set name = btrim(p_name), description = btrim(coalesce(p_description, '')),
    visibility = p_visibility, join_method = p_join_method,
    audience_profile_types = next_audience,
    default_notification_level = p_default_notification_level,
    identity_policy = p_identity_policy,
    posting_policy = p_posting_policy, hide_staff_roles = p_hide_staff_roles
  where group_record.id = p_group_id
  returning group_record.name, group_record.description, group_record.visibility,
    group_record.join_method, group_record.audience_profile_types,
    group_record.default_notification_level, group_record.identity_policy,
    group_record.posting_policy, group_record.hide_staff_roles, group_record.updated_at;
end;
$$;

ALTER FUNCTION "public"."update_group_settings"("p_group_id" "uuid", "p_name" "text", "p_description" "text", "p_visibility" "public"."group_visibility", "p_join_method" "public"."group_join_method", "p_audience_profile_types" "public"."profile_type"[], "p_default_notification_level" "public"."group_notification_level", "p_identity_policy" "public"."group_identity_policy", "p_posting_policy" "public"."group_posting_policy", "p_hide_staff_roles" boolean) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."preview_official_group_eligibility"("p_group_id" "uuid", "p_eligibility" "public"."group_eligibility", "p_eligible_profile_types" "public"."profile_type"[], "p_eligible_cohorts" smallint[]) RETURNS TABLE("added_count" bigint, "removed_count" bigint)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  target_group public.groups;
  candidate public.groups;
begin
  perform private.require_app_admin();

  if p_group_id is not null then
    select group_record.* into target_group
    from public.groups as group_record
    where group_record.id = p_group_id;
    if target_group.id is null then
      raise exception 'group not found' using errcode = 'P0002';
    end if;
    -- 비공식 그룹은 공식 전환(§7.21) 전에 동기화될 인원을 센다. 전환과 같이 그 그룹 운영진만 센다.
    if target_group.kind = 'unofficial' and not private.can_manage_group(p_group_id) then
      raise exception 'group administrator required' using errcode = '42501';
    end if;
    candidate := target_group;
  end if;
  -- 생성 전 확인 단계(§7.7)는 아직 없는 그룹의 가입 인원을 센다.
  candidate.kind := 'official';

  select target.eligibility, target.profile_types, target.cohorts
  into candidate.eligibility, candidate.eligible_profile_types, candidate.eligible_cohorts
  from private.normalize_group_eligibility(p_eligibility, p_eligible_profile_types, p_eligible_cohorts) as target;

  return query
  select
    count(*) filter (where membership.profile_id is null and private.official_group_eligible(candidate, profile)),
    count(*) filter (
      where membership.profile_id is not null
        and membership.role <> 'owner'
        and not private.official_group_eligible(candidate, profile)
    )
  from public.profiles as profile
  left join public.group_memberships as membership
    on membership.group_id = p_group_id
    and membership.profile_id = profile.id;
end;
$$;

ALTER FUNCTION "public"."preview_official_group_eligibility"("p_group_id" "uuid", "p_eligibility" "public"."group_eligibility", "p_eligible_profile_types" "public"."profile_type"[], "p_eligible_cohorts" smallint[]) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_official_group_eligibility"("p_group_id" "uuid", "p_eligibility" "public"."group_eligibility", "p_eligible_profile_types" "public"."profile_type"[], "p_eligible_cohorts" smallint[]) RETURNS TABLE("added_count" bigint, "removed_count" bigint)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  target_group public.groups;
begin
  -- 가입 대상은 대량 가입·제거를 일으키므로 그룹 역할이 아니라 앱 관리자 권한으로 바꾼다(§7.14).
  perform private.require_app_admin();

  -- 프로필 동기화는 이 잠금을 먼저 잡고 멤버 수 갱신으로 그룹 행을 나중에 잠근다. 같은 순서로 잡아야
  -- 동시에 돌 때 교착에 빠지지 않는다.
  perform private.lock_official_group_memberships();

  select group_record.* into target_group
  from public.groups as group_record
  where group_record.id = p_group_id
  for update;
  if target_group.id is null then
    raise exception 'group not found' using errcode = 'P0002';
  end if;
  if target_group.kind <> 'official' then
    raise exception 'only official groups have an eligibility target' using errcode = '55000';
  end if;

  update public.groups as group_record
  set eligibility = target.eligibility,
    eligible_profile_types = target.profile_types,
    eligible_cohorts = target.cohorts
  from private.normalize_group_eligibility(p_eligibility, p_eligible_profile_types, p_eligible_cohorts) as target
  where group_record.id = p_group_id;

  return query
  select synced.added_count, synced.removed_count
  from private.sync_official_group_members(p_group_id) as synced;
end;
$$;

ALTER FUNCTION "public"."update_official_group_eligibility"("p_group_id" "uuid", "p_eligibility" "public"."group_eligibility", "p_eligible_profile_types" "public"."profile_type"[], "p_eligible_cohorts" smallint[]) OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "private"."group_invites" (
    "group_id" "uuid" NOT NULL,
    "token" "text" NOT NULL,
    "created_by" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "allowed_profile_types" "public"."profile_type"[] DEFAULT ARRAY['student'::"public"."profile_type", 'alumni'::"public"."profile_type", 'teacher'::"public"."profile_type"] NOT NULL,
    CONSTRAINT "group_invites_allowed_profile_types_not_empty" CHECK (("cardinality"("allowed_profile_types") > 0)),
    CONSTRAINT "group_invites_expires_after_creation" CHECK (("expires_at" > "created_at")),
    CONSTRAINT "group_invites_token_format" CHECK (("token" ~ '^[a-f0-9]{32}$'::"text"))
);

ALTER TABLE "private"."group_invites" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."group_join_requests" (
    "group_id" "uuid" NOT NULL,
    "profile_id" bigint NOT NULL,
    "requested_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL
);

ALTER TABLE "public"."group_join_requests" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."group_media_objects" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "group_id" "uuid" NOT NULL,
    "slot" "public"."group_media_slot" NOT NULL,
    "object_path" "text" NOT NULL,
    "size_bytes" bigint NOT NULL,
    "width" integer NOT NULL,
    "height" integer NOT NULL,
    "status" "public"."group_media_status" DEFAULT 'pending'::"public"."group_media_status" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "ready_at" timestamp with time zone,
    "deleted_at" timestamp with time zone,
    CONSTRAINT "group_media_dimensions_check" CHECK (((("slot" = 'icon'::"public"."group_media_slot") AND ("width" = "height") AND (("width" >= 1) AND ("width" <= 512))) OR (("slot" = 'cover'::"public"."group_media_slot") AND ("width" = ("height" * 4)) AND (("width" >= 4) AND ("width" <= 2400))))),
    CONSTRAINT "group_media_path_check" CHECK (("object_path" = ((((("group_id")::"text" || '/'::"text") || ("slot")::"text") || '/'::"text") || ("id")::"text"))),
    CONSTRAINT "group_media_size_check" CHECK ((("size_bytes" >= 1) AND ("size_bytes" <=
CASE "slot"
    WHEN 'icon'::"public"."group_media_slot" THEN 1048576
    ELSE 4194304
END))),
    CONSTRAINT "group_media_status_timestamps_check" CHECK (((("status" = 'pending'::"public"."group_media_status") AND ("ready_at" IS NULL) AND ("deleted_at" IS NULL)) OR (("status" = 'ready'::"public"."group_media_status") AND ("ready_at" IS NOT NULL) AND ("deleted_at" IS NULL)) OR (("status" = 'deleted'::"public"."group_media_status") AND ("deleted_at" IS NOT NULL))))
);

ALTER TABLE "public"."group_media_objects" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."group_memberships" (
    "group_id" "uuid" NOT NULL,
    "profile_id" bigint NOT NULL,
    "role" "public"."group_member_role" DEFAULT 'member'::"public"."group_member_role" NOT NULL,
    "joined_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "posts_visited_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "pinned_at" timestamp with time zone,
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL
);

ALTER TABLE "public"."group_memberships" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."groups" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "slug" "text" NOT NULL,
    "slug_is_custom" boolean DEFAULT false NOT NULL,
    "kind" "public"."group_kind" NOT NULL,
    "name" "text" NOT NULL,
    "search_name" "text" GENERATED ALWAYS AS ("lower"("regexp_replace"("btrim"("name"), '[[:space:]]+'::"text", ''::"text", 'g'::"text"))) STORED,
    "description" "text" DEFAULT ''::"text" NOT NULL,
    "visibility" "public"."group_visibility",
    "join_method" "public"."group_join_method",
    "audience_profile_types" "public"."profile_type"[],
    "eligibility" "public"."group_eligibility",
    "eligible_profile_types" "public"."profile_type"[],
    "eligible_cohorts" smallint[],
    "default_notification_level" "public"."group_notification_level" DEFAULT 'all'::"public"."group_notification_level" NOT NULL,
    "identity_policy" "public"."group_identity_policy" NOT NULL,
    "posting_policy" "public"."group_posting_policy" NOT NULL,
    "hide_staff_roles" boolean DEFAULT false NOT NULL,
    "created_by" bigint NOT NULL,
    "icon_path" "text",
    "cover_path" "text",
    "member_count" bigint DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "groups_description_length" CHECK (("char_length"("description") <= 2000)),
    CONSTRAINT "groups_kind_policy" CHECK (((("kind" = 'official'::"public"."group_kind") AND ("visibility" IS NULL) AND ("join_method" IS NULL) AND ("audience_profile_types" IS NULL) AND ("eligibility" IS NOT NULL) AND (("eligibility" = 'profile_types'::"public"."group_eligibility") = ("eligible_profile_types" IS NOT NULL)) AND (("eligibility" = 'cohorts'::"public"."group_eligibility") = ("eligible_cohorts" IS NOT NULL))) OR (("kind" = 'unofficial'::"public"."group_kind") AND ("visibility" IS NOT NULL) AND ("join_method" IS NOT NULL) AND ("eligibility" IS NULL) AND ("eligible_profile_types" IS NULL) AND ("eligible_cohorts" IS NULL) AND (("visibility" = 'public'::"public"."group_visibility") OR ("join_method" = 'approval'::"public"."group_join_method")) AND (("visibility" = 'public'::"public"."group_visibility") = ("audience_profile_types" IS NOT NULL))))),
    CONSTRAINT "groups_audience_not_empty" CHECK ((("audience_profile_types" IS NULL) OR (("cardinality"("audience_profile_types") > 0) AND ("array_position"("audience_profile_types", NULL::"public"."profile_type") IS NULL)))),
    CONSTRAINT "groups_eligible_profile_types_not_empty" CHECK ((("eligible_profile_types" IS NULL) OR (("cardinality"("eligible_profile_types") > 0) AND ("array_position"("eligible_profile_types", NULL::"public"."profile_type") IS NULL)))),
    CONSTRAINT "groups_eligible_cohorts_valid" CHECK ((("eligible_cohorts" IS NULL) OR (("cardinality"("eligible_cohorts") > 0) AND ("array_position"("eligible_cohorts", NULL::smallint) IS NULL) AND (1 <= ALL ("eligible_cohorts")) AND (100 >= ALL ("eligible_cohorts"))))),
    CONSTRAINT "groups_member_count_nonnegative" CHECK (("member_count" >= 0)),
    CONSTRAINT "groups_name_length" CHECK ((("char_length"("btrim"("name")) >= 1) AND ("char_length"("btrim"("name")) <= 50))),
    CONSTRAINT "groups_slug_format" CHECK (char_length("slug") BETWEEN 4 AND 15 AND "slug" ~ '^[a-z0-9][a-z0-9-]{2,13}[a-z0-9]$'),
    CONSTRAINT "groups_slug_reserved" CHECK (("slug" <> ALL (ARRAY['create'::"text", 'discover'::"text"])))
);

ALTER TABLE "public"."groups" OWNER TO "postgres";

-- 아래 SQL 함수는 본문이 `public.groups`·`public.profiles` 행 형식을 읽으므로 표 정의 뒤에 둔다.
CREATE OR REPLACE FUNCTION "private"."official_group_eligible"("p_group" "public"."groups", "p_profile" "public"."profiles") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
  -- 기수 판정은 관련 기수를 따른다. 복학생은 원래 기수와 함께 생활하는 기수(`cohort + 1`)에 모두 속하고,
  -- 기수가 없는 교사는 기수 대상에 들지 않는다(§7.1). 앱 관리자는 대상과 관계없이 든다(ADR-0004).
  select p_group.kind = 'official'
    and p_profile.status = 'accepted'
    and p_profile.deleted_at is null
    and (p_profile.role = 'admin' or coalesce(
      case p_group.eligibility
        when 'everyone' then true
        when 'profile_types' then p_profile.type = any(p_group.eligible_profile_types)
        when 'cohorts' then p_profile.type in ('student', 'alumni')
          and (
            p_profile.cohort = any(p_group.eligible_cohorts)
            or (
              p_profile.is_returning_student
              and (p_profile.cohort + 1)::smallint = any(p_group.eligible_cohorts)
            )
          )
      end,
      false
    ));
$$;

ALTER FUNCTION "private"."official_group_eligible"("p_group" "public"."groups", "p_profile" "public"."profiles") OWNER TO "postgres";

-- 공식 그룹 자동 가입 때 받을 그룹 역할. 앱 관리자는 그룹 관리자다(ADR-0004).
CREATE OR REPLACE FUNCTION "private"."official_group_member_role"("p_profile" "public"."profiles") RETURNS "public"."group_member_role"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
  select case when p_profile.role = 'admin' then 'admin' else 'member' end::public.group_member_role;
$$;

ALTER FUNCTION "private"."official_group_member_role"("p_profile" "public"."profiles") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "private"."normalize_group_audience"("p_visibility" "public"."group_visibility", "p_join_method" "public"."group_join_method", "p_audience_profile_types" "public"."profile_type"[]) RETURNS "public"."profile_type"[]
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
begin
  if p_visibility = 'private' and p_join_method = 'open' then
    raise exception 'private groups require approval' using errcode = '22023';
  end if;
  -- 공개 대상은 공개 그룹에만 있다. 비공개 그룹은 링크를 받은 모든 승인 사용자가 요청한다(§7.5).
  if p_visibility = 'private' then
    return null;
  end if;
  if p_audience_profile_types is null
    or cardinality(p_audience_profile_types) = 0
    or array_position(p_audience_profile_types, null) is not null then
    raise exception 'public groups need at least one audience type' using errcode = '22023';
  end if;
  return array(
    select distinct audience.profile_type
    from unnest(p_audience_profile_types) as audience(profile_type)
    order by audience.profile_type
  );
end;
$$;

ALTER FUNCTION "private"."normalize_group_audience"("p_visibility" "public"."group_visibility", "p_join_method" "public"."group_join_method", "p_audience_profile_types" "public"."profile_type"[]) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "private"."normalize_group_eligibility"("p_eligibility" "public"."group_eligibility", "p_profile_types" "public"."profile_type"[], "p_cohorts" smallint[], OUT "eligibility" "public"."group_eligibility", OUT "profile_types" "public"."profile_type"[], OUT "cohorts" smallint[]) RETURNS "record"
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
begin
  eligibility := p_eligibility;
  if p_eligibility is null then
    raise exception 'eligibility target is required' using errcode = '22023';
  elsif p_eligibility = 'everyone' then
    if p_profile_types is not null or p_cohorts is not null then
      raise exception 'everyone target takes no profile types or cohorts' using errcode = '22023';
    end if;
  elsif p_eligibility = 'profile_types' then
    if p_cohorts is not null
      or p_profile_types is null
      or cardinality(p_profile_types) = 0
      or array_position(p_profile_types, null) is not null then
      raise exception 'profile type target needs at least one profile type' using errcode = '22023';
    end if;
    profile_types := array(
      select distinct target.profile_type
      from unnest(p_profile_types) as target(profile_type)
      order by target.profile_type
    );
  else
    if p_profile_types is not null
      or p_cohorts is null
      or cardinality(p_cohorts) = 0
      or array_position(p_cohorts, null) is not null
      or exists (select 1 from unnest(p_cohorts) as target(cohort) where target.cohort not between 1 and 100) then
      raise exception 'cohort target needs cohorts between 1 and 100' using errcode = '22023';
    end if;
    cohorts := array(
      select distinct target.cohort
      from unnest(p_cohorts) as target(cohort)
      order by target.cohort
    );
  end if;
end;
$$;

ALTER FUNCTION "private"."normalize_group_eligibility"("p_eligibility" "public"."group_eligibility", "p_profile_types" "public"."profile_type"[], "p_cohorts" smallint[], OUT "eligibility" "public"."group_eligibility", OUT "profile_types" "public"."profile_type"[], OUT "cohorts" smallint[]) OWNER TO "postgres";

ALTER TABLE ONLY "private"."group_invites"
    ADD CONSTRAINT "group_invites_pkey" PRIMARY KEY ("group_id");

ALTER TABLE ONLY "private"."group_invites"
    ADD CONSTRAINT "group_invites_token_key" UNIQUE ("token");

ALTER TABLE ONLY "public"."group_join_requests"
    ADD CONSTRAINT "group_join_requests_id_key" UNIQUE ("id");

ALTER TABLE ONLY "public"."group_join_requests"
    ADD CONSTRAINT "group_join_requests_pkey" PRIMARY KEY ("group_id", "profile_id");

ALTER TABLE ONLY "public"."group_media_objects"
    ADD CONSTRAINT "group_media_objects_object_path_key" UNIQUE ("object_path");

ALTER TABLE ONLY "public"."group_media_objects"
    ADD CONSTRAINT "group_media_objects_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."group_memberships"
    ADD CONSTRAINT "group_memberships_id_key" UNIQUE ("id");

ALTER TABLE ONLY "public"."group_memberships"
    ADD CONSTRAINT "group_memberships_pkey" PRIMARY KEY ("group_id", "profile_id");

ALTER TABLE ONLY "public"."groups"
    ADD CONSTRAINT "groups_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."groups"
    ADD CONSTRAINT "groups_slug_key" UNIQUE ("slug");

CREATE INDEX "group_join_requests_moderation_idx" ON "public"."group_join_requests" USING "btree" ("group_id", "requested_at", "id");

CREATE INDEX "group_join_requests_profile_idx" ON "public"."group_join_requests" USING "btree" ("profile_id", "requested_at" DESC);

CREATE INDEX "group_media_cleanup_idx" ON "public"."group_media_objects" USING "btree" ("created_at", "id") WHERE ("status" = ANY (ARRAY['pending'::"public"."group_media_status", 'deleted'::"public"."group_media_status"]));

CREATE UNIQUE INDEX "group_memberships_one_owner_idx" ON "public"."group_memberships" USING "btree" ("group_id") WHERE ("role" = 'owner'::"public"."group_member_role");

CREATE INDEX "group_memberships_profile_order_idx" ON "public"."group_memberships" USING "btree" ("profile_id", "pinned_at" DESC, "joined_at" DESC);

CREATE INDEX "group_memberships_roster_idx" ON "public"."group_memberships" USING "btree" ("group_id", "role", "joined_at", "id");

CREATE INDEX "groups_created_by_idx" ON "public"."groups" USING "btree" ("created_by");

CREATE INDEX "groups_discovery_idx" ON "public"."groups" USING "btree" ("member_count" DESC, "id") WHERE (("kind" = 'unofficial'::"public"."group_kind") AND ("visibility" = 'public'::"public"."group_visibility"));

CREATE UNIQUE INDEX "groups_official_name_unique_idx" ON "public"."groups" USING "btree" ("lower"("btrim"("name"))) WHERE ("kind" = 'official'::"public"."group_kind");

CREATE INDEX "groups_search_name_trgm_idx" ON "public"."groups" USING "gin" ("search_name" "extensions"."gin_trgm_ops") WHERE (("kind" = 'unofficial'::"public"."group_kind") AND ("visibility" = 'public'::"public"."group_visibility"));

CREATE OR REPLACE TRIGGER "group_join_requests_lock_group" BEFORE INSERT ON "public"."group_join_requests" FOR EACH ROW EXECUTE FUNCTION "private"."lock_group_for_join_request"();

CREATE OR REPLACE TRIGGER "group_memberships_sync_count" AFTER INSERT OR DELETE ON "public"."group_memberships" FOR EACH ROW EXECUTE FUNCTION "private"."sync_group_member_count"();

CREATE OR REPLACE TRIGGER "groups_initialize_memberships" AFTER INSERT ON "public"."groups" FOR EACH ROW EXECUTE FUNCTION "private"."initialize_group_memberships"();

CREATE OR REPLACE TRIGGER "groups_prevent_identity_changes" BEFORE UPDATE ON "public"."groups" FOR EACH ROW EXECUTE FUNCTION "private"."prevent_group_identity_changes"();

CREATE OR REPLACE TRIGGER "groups_set_updated_at" BEFORE UPDATE ON "public"."groups" FOR EACH ROW EXECUTE FUNCTION "private"."set_updated_at"();

CREATE OR REPLACE TRIGGER "profiles_sync_official_memberships" AFTER INSERT OR UPDATE OF "status", "type", "cohort", "is_returning_student", "deleted_at", "role" ON "public"."profiles" FOR EACH ROW EXECUTE FUNCTION "private"."sync_profile_official_memberships"();

ALTER TABLE ONLY "private"."group_invites"
    ADD CONSTRAINT "group_invites_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "private"."group_invites"
    ADD CONSTRAINT "group_invites_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."group_join_requests"
    ADD CONSTRAINT "group_join_requests_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."group_join_requests"
    ADD CONSTRAINT "group_join_requests_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."group_media_objects"
    ADD CONSTRAINT "group_media_objects_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."group_memberships"
    ADD CONSTRAINT "group_memberships_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."group_memberships"
    ADD CONSTRAINT "group_memberships_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."groups"
    ADD CONSTRAINT "groups_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id");

ALTER TABLE "private"."group_invites" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "group_invites_deny_client_access" ON "private"."group_invites" USING (false) WITH CHECK (false);

ALTER TABLE "public"."group_join_requests" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "group_join_requests_create_own" ON "public"."group_join_requests" FOR INSERT TO "authenticated" WITH CHECK ((("profile_id" = "private"."current_profile_id"()) AND "private"."can_request_group_join"("group_id")));

CREATE POLICY "group_join_requests_delete_own" ON "public"."group_join_requests" FOR DELETE TO "authenticated" USING (("profile_id" = "private"."current_profile_id"()));

CREATE POLICY "group_join_requests_select_own" ON "public"."group_join_requests" FOR SELECT TO "authenticated" USING (("profile_id" = "private"."current_profile_id"()));

ALTER TABLE "public"."group_media_objects" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "group_media_objects_no_direct_browser_read" ON "public"."group_media_objects" FOR SELECT TO "authenticated" USING (false);

ALTER TABLE "public"."group_memberships" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "group_memberships_join_open" ON "public"."group_memberships" FOR INSERT TO "authenticated" WITH CHECK ((("profile_id" = "private"."current_profile_id"()) AND ("role" = 'member'::"public"."group_member_role") AND (EXISTS ( SELECT 1
   FROM ("public"."profiles" "profile"
     JOIN "public"."groups" "group_record" ON (("group_record"."id" = "group_memberships"."group_id")))
  WHERE (("profile"."id" = "group_memberships"."profile_id") AND ("group_record"."kind" = 'unofficial'::"public"."group_kind") AND ("group_record"."visibility" = 'public'::"public"."group_visibility") AND ("group_record"."join_method" = 'open'::"public"."group_join_method") AND ("profile"."type" = ANY ("group_record"."audience_profile_types")))))));

CREATE POLICY "group_memberships_leave_own" ON "public"."group_memberships" FOR DELETE TO "authenticated" USING ((("profile_id" = "private"."current_profile_id"()) AND ("role" <> 'owner'::"public"."group_member_role") AND (EXISTS ( SELECT 1
   FROM "public"."groups" "group_record"
  WHERE (("group_record"."id" = "group_memberships"."group_id") AND ("group_record"."kind" = 'unofficial'::"public"."group_kind"))))));

CREATE POLICY "group_memberships_select_own" ON "public"."group_memberships" FOR SELECT TO "authenticated" USING (("profile_id" = "private"."current_profile_id"()));

CREATE POLICY "group_memberships_update_own" ON "public"."group_memberships" FOR UPDATE TO "authenticated" USING (("profile_id" = "private"."current_profile_id"())) WITH CHECK (("profile_id" = "private"."current_profile_id"()));

ALTER TABLE "public"."groups" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "groups_select_visible" ON "public"."groups" FOR SELECT TO "authenticated" USING (((EXISTS ( SELECT 1
    FROM "public"."profiles" "profile"
   WHERE (("profile"."id" = "private"."current_profile_id"()) AND ((("profile"."role" = 'admin'::"public"."app_role") AND ("groups"."kind" = 'official'::"public"."group_kind")) OR (("groups"."kind" = 'unofficial'::"public"."group_kind") AND ("groups"."visibility" = 'public'::"public"."group_visibility") AND ("profile"."type" = ANY ("groups"."audience_profile_types"))) OR "private"."is_group_member"("groups"."id")))))));

REVOKE ALL ON FUNCTION "private"."assert_group_invite_manager"("p_group_id" "uuid") FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."can_manage_group"("p_group_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."can_manage_group"("p_group_id" "uuid") TO "authenticated";

REVOKE ALL ON FUNCTION "private"."can_request_group_join"("p_group_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."can_request_group_join"("p_group_id" "uuid") TO "authenticated";

REVOKE ALL ON FUNCTION "private"."can_read_group_media"("p_object_path" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."can_read_group_media"("p_object_path" "text") TO "authenticated";

REVOKE ALL ON FUNCTION "private"."can_upload_group_media"("p_object_path" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."can_upload_group_media"("p_object_path" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "private"."initialize_group_memberships"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."lock_official_group_memberships"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."official_group_member_role"("p_profile" "public"."profiles") FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."normalize_group_audience"("p_visibility" "public"."group_visibility", "p_join_method" "public"."group_join_method", "p_audience_profile_types" "public"."profile_type"[]) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."normalize_group_eligibility"("p_eligibility" "public"."group_eligibility", "p_profile_types" "public"."profile_type"[], "p_cohorts" smallint[], OUT "eligibility" "public"."group_eligibility", OUT "profile_types" "public"."profile_type"[], OUT "cohorts" smallint[]) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."official_group_eligible"("p_group" "public"."groups", "p_profile" "public"."profiles") FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."is_group_member"("p_group_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "private"."is_group_member"("p_group_id" "uuid") TO "authenticated";

REVOKE ALL ON FUNCTION "private"."lock_group_for_join_request"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."prevent_group_identity_changes"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."recount_group_members"("p_group_id" "uuid") FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."sync_group_member_count"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."sync_official_group_members"("p_group_id" "uuid", OUT "added_count" bigint, OUT "removed_count" bigint) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."sync_profile_official_memberships"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "public"."accept_group_invite"("p_token" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."accept_group_invite"("p_token" "text") TO "authenticated";

REVOKE ALL ON FUNCTION "public"."approve_group_join_request"("p_group_id" "uuid", "p_request_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."approve_group_join_request"("p_group_id" "uuid", "p_request_id" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."get_group_link_preview"("p_slug" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_group_link_preview"("p_slug" "text") TO "authenticated";

REVOKE ALL ON FUNCTION "public"."create_group"("p_kind" "public"."group_kind", "p_name" "text", "p_description" "text", "p_slug" "text", "p_visibility" "public"."group_visibility", "p_join_method" "public"."group_join_method", "p_audience_profile_types" "public"."profile_type"[], "p_eligibility" "public"."group_eligibility", "p_eligible_profile_types" "public"."profile_type"[], "p_eligible_cohorts" smallint[], "p_default_notification_level" "public"."group_notification_level", "p_identity_policy" "public"."group_identity_policy", "p_posting_policy" "public"."group_posting_policy", "p_hide_staff_roles" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."create_group"("p_kind" "public"."group_kind", "p_name" "text", "p_description" "text", "p_slug" "text", "p_visibility" "public"."group_visibility", "p_join_method" "public"."group_join_method", "p_audience_profile_types" "public"."profile_type"[], "p_eligibility" "public"."group_eligibility", "p_eligible_profile_types" "public"."profile_type"[], "p_eligible_cohorts" smallint[], "p_default_notification_level" "public"."group_notification_level", "p_identity_policy" "public"."group_identity_policy", "p_posting_policy" "public"."group_posting_policy", "p_hide_staff_roles" boolean) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."delete_group"("p_group_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."delete_group"("p_group_id" "uuid") TO "authenticated";

REVOKE ALL ON FUNCTION "public"."discover_groups"("p_query" "text", "p_include_joined" boolean, "p_after_rank" smallint, "p_after_member_count" bigint, "p_after_id" "uuid", "p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."discover_groups"("p_query" "text", "p_include_joined" boolean, "p_after_rank" smallint, "p_after_member_count" bigint, "p_after_id" "uuid", "p_limit" integer) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."finalize_group_media"("p_media_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."finalize_group_media"("p_media_id" "uuid") TO "authenticated";

REVOKE ALL ON FUNCTION "public"."get_group_invite"("p_group_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_group_invite"("p_group_id" "uuid") TO "authenticated";

REVOKE ALL ON FUNCTION "public"."get_group_invite_preview"("p_token" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_group_invite_preview"("p_token" "text") TO "authenticated";

REVOKE ALL ON FUNCTION "public"."issue_group_invite"("p_group_id" "uuid", "p_hours" integer, "p_allowed_profile_types" "public"."profile_type"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."issue_group_invite"("p_group_id" "uuid", "p_hours" integer, "p_allowed_profile_types" "public"."profile_type"[]) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."list_group_join_requests"("p_group_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."list_group_join_requests"("p_group_id" "uuid") TO "authenticated";

REVOKE ALL ON FUNCTION "public"."list_group_members"("p_group_id" "uuid", "p_query" "text", "p_after_role" "public"."group_member_role", "p_after_joined_at" timestamp with time zone, "p_after_membership_id" "uuid", "p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."list_group_members"("p_group_id" "uuid", "p_query" "text", "p_after_role" "public"."group_member_role", "p_after_joined_at" timestamp with time zone, "p_after_membership_id" "uuid", "p_limit" integer) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."search_group_mention_candidates"("p_group_id" "uuid", "p_query" "text", "p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."search_group_mention_candidates"("p_group_id" "uuid", "p_query" "text", "p_limit" integer) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."prepare_group_media"("p_group_id" "uuid", "p_slot" "public"."group_media_slot", "p_size_bytes" bigint, "p_width" integer, "p_height" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."prepare_group_media"("p_group_id" "uuid", "p_slot" "public"."group_media_slot", "p_size_bytes" bigint, "p_width" integer, "p_height" integer) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."reject_group_join_request"("p_group_id" "uuid", "p_request_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."reject_group_join_request"("p_group_id" "uuid", "p_request_id" "uuid") TO "authenticated";

REVOKE ALL ON FUNCTION "public"."remove_group_media"("p_group_id" "uuid", "p_slot" "public"."group_media_slot") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."remove_group_media"("p_group_id" "uuid", "p_slot" "public"."group_media_slot") TO "authenticated";

REVOKE ALL ON FUNCTION "public"."revoke_group_invite"("p_group_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."revoke_group_invite"("p_group_id" "uuid") TO "authenticated";

REVOKE ALL ON FUNCTION "public"."transfer_group_ownership"("p_group_id" "uuid", "p_target_membership_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."transfer_group_ownership"("p_group_id" "uuid", "p_target_membership_id" "uuid") TO "authenticated";

REVOKE ALL ON FUNCTION "public"."update_group_member_role"("p_group_id" "uuid", "p_membership_id" "uuid", "p_role" "public"."group_member_role") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."update_group_member_role"("p_group_id" "uuid", "p_membership_id" "uuid", "p_role" "public"."group_member_role") TO "authenticated";

REVOKE ALL ON FUNCTION "public"."update_group_settings"("p_group_id" "uuid", "p_name" "text", "p_description" "text", "p_visibility" "public"."group_visibility", "p_join_method" "public"."group_join_method", "p_audience_profile_types" "public"."profile_type"[], "p_default_notification_level" "public"."group_notification_level", "p_identity_policy" "public"."group_identity_policy", "p_posting_policy" "public"."group_posting_policy", "p_hide_staff_roles" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."update_group_settings"("p_group_id" "uuid", "p_name" "text", "p_description" "text", "p_visibility" "public"."group_visibility", "p_join_method" "public"."group_join_method", "p_audience_profile_types" "public"."profile_type"[], "p_default_notification_level" "public"."group_notification_level", "p_identity_policy" "public"."group_identity_policy", "p_posting_policy" "public"."group_posting_policy", "p_hide_staff_roles" boolean) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."convert_group_to_official"("p_group_id" "uuid", "p_eligibility" "public"."group_eligibility", "p_eligible_profile_types" "public"."profile_type"[], "p_eligible_cohorts" smallint[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."convert_group_to_official"("p_group_id" "uuid", "p_eligibility" "public"."group_eligibility", "p_eligible_profile_types" "public"."profile_type"[], "p_eligible_cohorts" smallint[]) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."convert_group_to_unofficial"("p_group_id" "uuid", "p_visibility" "public"."group_visibility", "p_join_method" "public"."group_join_method", "p_audience_profile_types" "public"."profile_type"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."convert_group_to_unofficial"("p_group_id" "uuid", "p_visibility" "public"."group_visibility", "p_join_method" "public"."group_join_method", "p_audience_profile_types" "public"."profile_type"[]) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."preview_official_group_eligibility"("p_group_id" "uuid", "p_eligibility" "public"."group_eligibility", "p_eligible_profile_types" "public"."profile_type"[], "p_eligible_cohorts" smallint[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."preview_official_group_eligibility"("p_group_id" "uuid", "p_eligibility" "public"."group_eligibility", "p_eligible_profile_types" "public"."profile_type"[], "p_eligible_cohorts" smallint[]) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."update_official_group_eligibility"("p_group_id" "uuid", "p_eligibility" "public"."group_eligibility", "p_eligible_profile_types" "public"."profile_type"[], "p_eligible_cohorts" smallint[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."update_official_group_eligibility"("p_group_id" "uuid", "p_eligibility" "public"."group_eligibility", "p_eligible_profile_types" "public"."profile_type"[], "p_eligible_cohorts" smallint[]) TO "authenticated";

GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."group_join_requests" TO "service_role";
GRANT SELECT,DELETE ON TABLE "public"."group_join_requests" TO "authenticated";

GRANT INSERT("group_id") ON TABLE "public"."group_join_requests" TO "authenticated";

GRANT INSERT("profile_id") ON TABLE "public"."group_join_requests" TO "authenticated";

GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."group_media_objects" TO "service_role";

GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."group_memberships" TO "service_role";
GRANT SELECT,DELETE ON TABLE "public"."group_memberships" TO "authenticated";

GRANT INSERT("group_id") ON TABLE "public"."group_memberships" TO "authenticated";

GRANT INSERT("profile_id") ON TABLE "public"."group_memberships" TO "authenticated";

GRANT UPDATE("pinned_at") ON TABLE "public"."group_memberships" TO "authenticated";

GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."groups" TO "service_role";
GRANT SELECT ON TABLE "public"."groups" TO "authenticated";

REVOKE MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."groups" FROM "anon", "authenticated";

REVOKE MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."group_memberships" FROM "anon", "authenticated";

REVOKE MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."group_join_requests" FROM "anon", "authenticated";

REVOKE MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."group_media_objects" FROM "anon", "authenticated";

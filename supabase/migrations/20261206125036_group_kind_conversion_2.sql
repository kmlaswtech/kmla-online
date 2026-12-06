SET local check_function_bodies = off;

CREATE OR REPLACE FUNCTION private.notify_group_changed()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  actor_profile_id bigint := private.current_profile_id();
  recipient record;
  event_kind public.notification_kind;
  event_importance public.notification_importance;
  event_title text;
begin
  if actor_profile_id is null then return new; end if;
  -- 종류 전환은 공개 여부·가입 방식도 함께 바꾸지만, 전환 RPC가 남은 멤버에게만 전환 알림을 보낸다.
  if old.kind is distinct from new.kind then return new; end if;
  -- 그룹 삭제 알림은 여기서 보내지 않는다. 삭제가 UPDATE 가 아니라 DELETE 라 트리거가 볼 수
  -- 없고, 알림이 그룹 이름을 제목에 실어야 하기 때문이다. public.delete_group 이 보낸다.
  if old.visibility is distinct from new.visibility
    or old.join_method is distinct from new.join_method
    or old.audience_profile_types is distinct from new.audience_profile_types
    or old.identity_policy is distinct from new.identity_policy
    or old.posting_policy is distinct from new.posting_policy
    or old.hide_staff_roles is distinct from new.hide_staff_roles then
    event_kind := 'group_policy_changed';
    event_importance := 'normal';
    event_title := '그룹 운영 정책이 변경되었습니다.';
  else
    return new;
  end if;

  for recipient in select profile_id from public.group_memberships where group_id = new.id
  loop
    perform private.emit_notification(
      'group-change:' || new.id::text || ':' || txid_current()::text || ':' || recipient.profile_id::text,
      recipient.profile_id, event_kind, event_importance, 'group', 'staff',
      actor_profile_id, '운영진', null, event_title, new.id
    );
  end loop;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION private.prevent_group_identity_changes()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SET search_path TO ''
  AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.accept_group_invite (
  p_token text
)
  RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.convert_group_to_official (
  p_group_id               uuid,
  p_eligibility            public.group_eligibility,
  p_eligible_profile_types public.profile_type[],
  p_eligible_cohorts       smallint[]
)
  RETURNS TABLE (
    added_count   bigint,
    removed_count bigint
  )
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

REVOKE ALL ON FUNCTION "public"."convert_group_to_official"(uuid, public.group_eligibility, public.profile_type[], smallint[]) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.convert_group_to_unofficial (
  p_group_id               uuid,
  p_visibility             public.group_visibility,
  p_join_method            public.group_join_method,
  p_audience_profile_types public.profile_type[]
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

REVOKE ALL ON FUNCTION "public"."convert_group_to_unofficial"(uuid, public.group_visibility, public.group_join_method, public.profile_type[]) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.preview_official_group_eligibility (
  p_group_id               uuid,
  p_eligibility            public.group_eligibility,
  p_eligible_profile_types public.profile_type[],
  p_eligible_cohorts       smallint[]
)
  RETURNS TABLE (
    added_count   bigint,
    removed_count bigint
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.transfer_group_ownership (
  p_group_id             uuid,
  p_target_membership_id uuid
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

GRANT EXECUTE ON FUNCTION "public"."convert_group_to_official"(uuid, public.group_eligibility, public.profile_type[], smallint[]) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."convert_group_to_official"(uuid, public.group_eligibility, public.profile_type[], smallint[]) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."convert_group_to_official"(uuid, public.group_eligibility, public.profile_type[], smallint[]) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."convert_group_to_unofficial"(uuid, public.group_visibility, public.group_join_method, public.profile_type[]) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."convert_group_to_unofficial"(uuid, public.group_visibility, public.group_join_method, public.profile_type[]) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."convert_group_to_unofficial"(uuid, public.group_visibility, public.group_join_method, public.profile_type[]) TO "postgres";


SET local check_function_bodies = off;

CREATE OR REPLACE FUNCTION private.assert_group_invite_manager (
  p_group_id uuid
)
  RETURNS void
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.can_read_group_media (
  p_object_path text
)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.can_request_group_join (
  p_group_id uuid
)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;


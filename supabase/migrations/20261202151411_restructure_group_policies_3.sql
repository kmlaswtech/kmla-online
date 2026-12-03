SET local check_function_bodies = off;

CREATE OR REPLACE FUNCTION private.emit_notification (
  p_event_key            text,
  p_recipient_profile_id bigint,
  p_kind                 public.notification_kind,
  p_importance           public.notification_importance,
  p_category             public.notification_category,
  p_actor_identity       public.notification_actor_identity,
  p_actor_profile_id     bigint,
  p_actor_display_name   text,
  p_actor_avatar_path    text,
  p_title                text,
  p_group_id             uuid                               DEFAULT NULL::uuid,
  p_post_id              uuid                               DEFAULT NULL::uuid,
  p_comment_id           uuid                               DEFAULT NULL::uuid,
  p_target_profile_id    bigint                             DEFAULT NULL::bigint,
  p_reservation_id       bigint                             DEFAULT NULL::bigint,
  p_aggregate_key        text                               DEFAULT NULL::text
)
  RETURNS uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  created_notification_id uuid;
begin
  if p_recipient_profile_id is null
    or p_event_key is null
    or p_actor_profile_id = p_recipient_profile_id then
    return null;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(coalesce(p_aggregate_key, p_event_key), 0)
  );

  insert into private.notification_event_keys (event_key)
  values (p_event_key)
  on conflict do nothing;
  if not found then
    select event.notification_id into created_notification_id
    from private.notification_event_keys as event
    where event.event_key = p_event_key;
    return created_notification_id;
  end if;

  -- 정지 기간에 생긴 알림은 만들지 않고 해제 뒤에도 보내지 않는다(§14.12). event key는 남겨, 멘션을
  -- 고쳐 다시 넣는 것처럼 같은 사건이 해제 뒤 다시 들어와도 새 알림이 되지 않게 한다.
  if private.profile_suspended(p_recipient_profile_id) then
    return null;
  end if;

  if exists (
    select 1
    from public.profiles as recipient
    where recipient.id = p_recipient_profile_id
      and recipient.deleted_at is not null
  ) then
    return null;
  end if;

  if p_aggregate_key is not null then
    select event.notification_id into created_notification_id
    from private.notification_event_keys as event
    where event.event_key = p_aggregate_key
    for update;
  end if;

  if created_notification_id is not null then
    update public.notifications
    set actor_identity = p_actor_identity,
      actor_profile_id = case when p_actor_identity = 'identified' then p_actor_profile_id end,
      actor_display_name = p_actor_display_name,
      actor_avatar_path = p_actor_avatar_path,
      actor_count = actor_count + 1,
      -- now()는 트랜잭션 시작 시각이다. 먼저 시작해 늦게 모인 활동이 시각을 되돌리거나 created_at보다
      -- 이르게 만들지 않게 한다.
      last_activity_at = greatest(last_activity_at, now()),
      read_at = null
    where id = created_notification_id;

    -- 집계된 활동도 Push는 따로 보낸다. 반응처럼 Push를 지원하지 않는 종류는 허용 검사에서 빠진다.
    perform private.enqueue_notification_push(created_notification_id, p_event_key);
  else
    insert into public.notifications (
      recipient_profile_id, kind, importance, category, actor_identity,
      actor_profile_id, actor_display_name, actor_avatar_path, group_id, post_id,
      comment_id, target_profile_id, reservation_id, title
    ) values (
      p_recipient_profile_id, p_kind, p_importance, p_category, p_actor_identity,
      case when p_actor_identity = 'identified' then p_actor_profile_id end,
      p_actor_display_name, p_actor_avatar_path, p_group_id, p_post_id,
      p_comment_id, p_target_profile_id, p_reservation_id, btrim(p_title)
    ) returning id into created_notification_id;

    if p_aggregate_key is not null then
      insert into private.notification_event_keys (event_key, notification_id)
      values (p_aggregate_key, created_notification_id)
      on conflict (event_key) do update set notification_id = excluded.notification_id;
    end if;

    perform private.enqueue_notification_push(created_notification_id, p_event_key);
  end if;

  update private.notification_event_keys as event
  set notification_id = created_notification_id
  where event.event_key = p_event_key;

  return created_notification_id;
end;
$function$;

CREATE OR REPLACE FUNCTION private.initialize_group_memberships()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
    perform pg_catalog.pg_advisory_xact_lock(4815162342);

    insert into public.group_memberships (group_id, profile_id)
    select new.id, profile.id
    from public.profiles as profile
    where private.official_group_eligible(new, profile)
    on conflict on constraint group_memberships_pkey do nothing;
  end if;

  insert into public.group_memberships (group_id, profile_id, role)
  values (new.id, creator.id, 'owner')
  on conflict on constraint group_memberships_pkey do update set role = excluded.role;

  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION private.lock_group_for_join_request()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.normalize_group_audience (
  p_visibility             public.group_visibility,
  p_join_method            public.group_join_method,
  p_audience_profile_types public.profile_type[]
)
  RETURNS public.profile_type[]
  LANGUAGE plpgsql
  IMMUTABLE
  SET search_path TO ''
  AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.normalize_group_eligibility (
  p_eligibility   public.group_eligibility,
  p_profile_types public.profile_type[],
  p_cohorts       smallint[],
  OUT             eligibility public.group_eligibility,
  OUT             profile_types public.profile_type[],
  OUT             cohorts smallint[]
)
  RETURNS record
  LANGUAGE plpgsql
  IMMUTABLE
  SET search_path TO ''
  AS $function$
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
    and (
      p_notification.category = 'moderation'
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
        where membership.group_id = p_notification.group_id
          and membership.profile_id = p_notification.recipient_profile_id
          and membership.notification_level = 'all'
      )
    )
  from (select 1) as singleton
  left join public.notification_preferences as preference
    on preference.profile_id = p_notification.recipient_profile_id;
$function$;

CREATE OR REPLACE FUNCTION private.notification_push_content (
  p_notification_id uuid
)
  RETURNS TABLE (
    title text,
    body  text
  )
  LANGUAGE sql
  STABLE
  SET search_path TO ''
  AS $function$
  with source as (
    select notification.*,
      target_group.name as group_name,
      case
        when char_length(btrim(target_post.title)) > 40
          then '“' || left(btrim(target_post.title), 39) || '…”'
        else '“' || btrim(target_post.title) || '”'
      end as post_title,
      coalesce(notification.actor_display_name, '탈퇴한 사용자')
        || case
          when notification.actor_count > 1
            then ' 외 ' || (notification.actor_count - 1)::text || '명'
          else ''
        end as actor,
      membership.role as member_role
    from public.notifications as notification
    left join public.groups as target_group on target_group.id = notification.group_id
    left join public.posts as target_post on target_post.id = notification.post_id
    left join public.group_memberships as membership
      on membership.group_id = notification.group_id
      and membership.profile_id = notification.recipient_profile_id
    where notification.id = p_notification_id
  ), content as (
    select
      case
        when source.kind in (
          'post_commented', 'comment_replied', 'post_mentioned', 'comment_mentioned'
        ) then source.actor || coalesce(' · ' || source.group_name, '')
        when source.kind in ('timeline_posted', 'timeline_post_deleted') then source.actor
        when source.kind in ('post_moderated', 'comment_moderated', 'anonymous_activity_restricted')
          then '운영 조치'
        when source.kind = 'gongang_preempted' then '공강 예약'
        when source.kind = 'poked' then '콕 찌르기'
        -- 빠진 그룹은 더 열 수 없어 `group_id`가 없다. 그룹 이름은 표시 이름에 실려 있다.
        when source.kind = 'official_group_left' then source.actor
        when source.group_name is not null then source.group_name
        else 'KMLA Online'
      end as title,
      case source.kind
        when 'post_commented' then
          coalesce(source.post_title || '에 ', '내 게시물에 ') || '댓글을 남겼습니다.'
        when 'comment_replied' then
          coalesce(source.post_title || '에서 ', '') || '내 댓글에 답글을 남겼습니다.'
        when 'post_mentioned' then
          coalesce(source.post_title || '에서 ', '게시물에서 ') || '회원님을 멘션했습니다.'
        when 'comment_mentioned' then
          coalesce(source.post_title || '의 댓글에서 ', '댓글에서 ') || '회원님을 멘션했습니다.'
        when 'timeline_posted' then '내 타임라인에 게시물을 남겼습니다.'
        when 'timeline_post_deleted' then '타임라인에 남긴 내 게시물을 삭제했습니다.'
        -- 새 그룹 게시물 알림의 `title`은 게시물 제목이다. 메시지 그룹 카드처럼 작성자를 앞에 둔다.
        when 'group_posted' then source.actor || ': ' || source.title
        when 'group_join_requested' then source.actor || '님이 가입을 요청했습니다.'
        when 'group_join_approved' then '가입 요청이 승인되었습니다.'
        when 'group_join_rejected' then '가입 요청이 거절되었습니다.'
        -- 알림에 바뀐 역할을 남기지 않으므로 지금 역할을 쓴다. 그사이 다시 바뀌었으면 최신 역할이다.
        when 'group_role_changed' then case source.member_role
          when 'owner' then '내 역할이 소유자로 변경되었습니다.'
          when 'admin' then '내 역할이 관리자로 변경되었습니다.'
          when 'manager' then '내 역할이 매니저로 변경되었습니다.'
          when 'member' then '내 역할이 멤버로 변경되었습니다.'
          else '내 그룹 역할이 변경되었습니다.'
        end
        when 'official_group_joined' then '공식 그룹에 자동으로 가입되었습니다.'
        -- `title`은 `회원님을 콕(푹) 찔렀습니다.`다. 이름 뒤에 `님`을 붙여 문장으로 잇는다.
        when 'poked' then coalesce(source.actor_display_name, '탈퇴한 사용자') || '님'
          || case
            when source.actor_count > 1 then ' 외 ' || (source.actor_count - 1)::text || '명이 '
            else '이 '
          end || source.title
        when 'anonymous_activity_restricted' then
          coalesce(source.group_name || ' 그룹에서 ', '그룹에서 ') || '익명 활동이 제한되었습니다.'
        when 'account_approved' then '가입이 승인되었습니다. 이제 KMLA Online을 이용할 수 있습니다.'
        -- 반려 사유는 본인 메일함에만 보낸다(기능 명세 §14.6).
        when 'account_rejected' then
          '가입 신청이 반려되었습니다. 학교 프로필 설정에서 정보를 고쳐 다시 제출해 주세요.'
        when 'account_unblocked' then
          '차단이 해제되었습니다. 학교 프로필 설정에서 정보를 확인하고 다시 제출해 주세요.'
        else source.title
      end as body
    from source
  )
  -- 서비스 워커 검증 한도(제목 160자, 본문 240자)와 같다. 둘 다 code point로 센다.
  select left(content.title, 160), left(content.body, 240)
  from content;
$function$;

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

CREATE OR REPLACE FUNCTION private.notify_official_groups_left (
  p_profile_id  bigint,
  p_group_names text[]
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  group_count integer := coalesce(cardinality(p_group_names), 0);
begin
  if group_count = 0 then
    return;
  end if;
  perform private.emit_notification(
    'official-group-left:' || p_profile_id::text || ':' || gen_random_uuid()::text,
    p_profile_id, 'official_group_left', 'normal', 'group', 'system', null,
    case
      when group_count = 1 then p_group_names[1]
      else p_group_names[1] || ' 외 ' || (group_count - 1)::text || '개'
    end,
    null,
    '가입 대상에서 벗어나 공식 그룹에서 제외되었습니다.'
  );
end;
$function$;

CREATE OR REPLACE FUNCTION private.official_group_eligible (
  p_group   public.groups,
  p_profile public.profiles
)
  RETURNS boolean
  LANGUAGE sql
  IMMUTABLE
  SET search_path TO ''
  AS $function$
  -- 기수 판정은 관련 기수를 따른다. 복학생은 원래 기수와 함께 생활하는 기수(`cohort + 1`)에 모두 속하고,
  -- 기수가 없는 교사는 기수 대상에 들지 않는다(§7.1).
  select p_group.kind = 'official'
    and p_profile.status = 'accepted'
    and p_profile.deleted_at is null
    and coalesce(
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
    );
$function$;

CREATE OR REPLACE FUNCTION private.sync_official_group_members (
  p_group_id uuid,
  OUT        added_count bigint,
  OUT        removed_count bigint
)
  RETURNS record
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  target_group public.groups;
  removed record;
begin
  perform pg_catalog.pg_advisory_xact_lock(4815162342);

  select group_record.* into target_group
  from public.groups as group_record
  where group_record.id = p_group_id and group_record.kind = 'official';

  if target_group.id is null then
    raise exception 'official group not found' using errcode = 'P0002';
  end if;

  insert into public.group_memberships (group_id, profile_id)
  select target_group.id, profile.id
  from public.profiles as profile
  where private.official_group_eligible(target_group, profile)
  on conflict on constraint group_memberships_pkey do nothing;
  get diagnostics added_count = row_count;

  -- 멤버십은 가입 대상을 양방향으로 따른다. 소유자만 대상 밖에 남는다(§7.1).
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
$function$;

CREATE OR REPLACE FUNCTION private.sync_profile_official_memberships()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  removed_group_names text[];
begin
  if not (
    tg_op = 'INSERT'
    or old.status is distinct from new.status
    or old.type is distinct from new.type
    or old.cohort is distinct from new.cohort
    or old.is_returning_student is distinct from new.is_returning_student
    or old.deleted_at is distinct from new.deleted_at
  ) then
    return new;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(4815162342);

  if new.status = 'accepted' and new.deleted_at is null then
    insert into public.group_memberships (group_id, profile_id)
    select group_record.id, new.id
    from public.groups as group_record
    where private.official_group_eligible(group_record, new)
    on conflict on constraint group_memberships_pkey do nothing;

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

    if removed_group_names is not null then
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

CREATE OR REPLACE FUNCTION public.approve_group_join_request (
  p_group_id   uuid,
  p_request_id uuid
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.create_group (
  p_kind                       public.group_kind,
  p_name                       text,
  p_description                text                            DEFAULT ''::text,
  p_slug                       text                            DEFAULT NULL::text,
  p_visibility                 public.group_visibility         DEFAULT NULL::public.group_visibility,
  p_join_method                public.group_join_method        DEFAULT NULL::public.group_join_method,
  p_audience_profile_types     public.profile_type[]           DEFAULT NULL::public.profile_type[],
  p_eligibility                public.group_eligibility        DEFAULT NULL::public.group_eligibility,
  p_eligible_profile_types     public.profile_type[]           DEFAULT NULL::public.profile_type[],
  p_eligible_cohorts           smallint[]                      DEFAULT NULL::smallint[],
  p_default_notification_level public.group_notification_level DEFAULT 'all'::public.group_notification_level,
  p_identity_policy            public.group_identity_policy    DEFAULT 'optional_anonymous'::public.group_identity_policy,
  p_posting_policy             public.group_posting_policy     DEFAULT 'members'::public.group_posting_policy,
  p_hide_staff_roles           boolean                         DEFAULT false
)
  RETURNS TABLE (
    group_id uuid,
    slug     text
  )
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
    from private.normalize_group_eligibility(
      coalesce(p_eligibility, 'profile_types'),
      case when p_eligibility is null then array['student']::public.profile_type[] else p_eligible_profile_types end,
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
$function$;

REVOKE ALL
  ON FUNCTION
    "public"."create_group"(public.group_kind, text, text, text, public.group_visibility, public.group_join_method, public.profile_type[], public.group_eligibility,
    public.profile_type[], smallint[], public.group_notification_level, public.group_identity_policy, public.group_posting_policy, boolean)
  FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.discover_groups (
  p_query              text     DEFAULT ''::text,
  p_include_joined     boolean  DEFAULT false,
  p_after_rank         smallint DEFAULT NULL::smallint,
  p_after_member_count bigint   DEFAULT NULL::bigint,
  p_after_id           uuid     DEFAULT NULL::uuid,
  p_limit              integer  DEFAULT 13
)
  RETURNS TABLE (
    group_id         uuid,
    slug             text,
    name             text,
    description      text,
    join_method      public.group_join_method,
    identity_policy  public.group_identity_policy,
    icon_path        text,
    cover_path       text,
    member_count     bigint,
    membership_state text,
    member_role      public.group_member_role,
    requested_at     timestamp with time zone,
    sort_rank        smallint
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

REVOKE ALL ON FUNCTION "public"."discover_groups"(text, boolean, smallint, bigint, uuid, integer) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.get_group_invite_preview (
  p_token text
)
  RETURNS TABLE (
    group_id              uuid,
    slug                  text,
    name                  text,
    description           text,
    visibility            public.group_visibility,
    join_method           public.group_join_method,
    identity_policy       public.group_identity_policy,
    posting_policy        public.group_posting_policy,
    member_count          bigint,
    expires_at            timestamp with time zone,
    already_member        boolean,
    allowed_profile_types public.profile_type[],
    profile_type_allowed  boolean
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

REVOKE ALL ON FUNCTION "public"."get_group_invite_preview"(text) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.get_group_link_preview (
  p_slug text
)
  RETURNS TABLE (
    group_id               uuid,
    slug                   text,
    name                   text,
    description            text,
    visibility             public.group_visibility,
    join_method            public.group_join_method,
    identity_policy        public.group_identity_policy,
    posting_policy         public.group_posting_policy,
    member_count           bigint,
    requested_at           timestamp with time zone,
    audience_profile_types public.profile_type[],
    audience_allowed       boolean
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

REVOKE ALL ON FUNCTION "public"."get_group_link_preview"(text) FROM PUBLIC, "anon", "service_role";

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
    if target_group.kind <> 'official' then
      raise exception 'only official groups have an eligibility target' using errcode = '55000';
    end if;
    candidate := target_group;
  else
    -- 생성 전 확인 단계(§7.7)는 아직 없는 그룹의 가입 인원을 센다.
    candidate.kind := 'official';
  end if;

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

REVOKE ALL ON FUNCTION "public"."preview_official_group_eligibility"(uuid, public.group_eligibility, public.profile_type[], smallint[]) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.search_directory (
  p_query text DEFAULT ''::text
)
  RETURNS TABLE (
    result_kind text,
    result_id   text,
    result_name text,
    avatar_path text,
    sort_rank   smallint
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  caller_profile public.profiles;
  normalized_query text := lower(
    regexp_replace(btrim(coalesce(p_query, '')), '[[:space:]]+', '', 'g')
  );
begin
  select profile.*
  into caller_profile
  from public.profiles as profile
  where profile.auth_user_id = auth.uid()
    and profile.status = 'accepted'
    and profile.deleted_at is null
    and not private.profile_suspended(profile.id);

  if caller_profile.id is null then
    raise exception 'search requires an accepted profile' using errcode = '42501';
  end if;

  if char_length(normalized_query) < 2 then
    return;
  end if;

  return query
  (
    select
      'profile'::text,
      person.pub_id,
      person.name,
      person.avatar_path,
      case
        when person.search_name = normalized_query then 0
        when person.search_name like normalized_query || '%' then 1
        else 2
      end::smallint
    from public.profiles as person
    where person.status = 'accepted'
      and person.deleted_at is null
      and person.search_name like '%' || normalized_query || '%'
    order by 5, person.name
    limit 5
  )
  union all
  (
    select
      'group'::text,
      group_record.slug,
      group_record.name,
      group_record.icon_path,
      case
        when group_record.search_name = normalized_query then 0
        when group_record.search_name like normalized_query || '%' then 1
        else 2
      end::smallint
    from public.groups as group_record
    -- 그룹 RLS(`groups_select_visible`)와 같은 범위다(§3.6).
    where (
        (group_record.kind = 'official' and caller_profile.role = 'admin')
        or (
          group_record.kind = 'unofficial'
          and group_record.visibility = 'public'
          and caller_profile.type = any(group_record.audience_profile_types)
        )
        or exists (
          select 1
          from public.group_memberships as membership
          where membership.group_id = group_record.id
            and membership.profile_id = caller_profile.id
        )
      )
      and group_record.search_name like '%' || normalized_query || '%'
    order by 5, group_record.name
    limit 5
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.set_my_group_notification_level (
  p_group_id uuid,
  p_level    public.group_notification_level
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  if auth.uid() is null or private.current_profile_id() is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;
  if p_level is null then
    raise exception 'group notification level must not be null' using errcode = '22023';
  end if;
  update public.group_memberships
  set notification_level = p_level
  where group_id = p_group_id and profile_id = private.current_profile_id();
  if not found then
    raise exception 'group membership required' using errcode = '42501';
  end if;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."set_my_group_notification_level"(uuid, public.group_notification_level) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.update_group_settings (
  p_group_id                   uuid,
  p_name                       text,
  p_description                text,
  p_visibility                 public.group_visibility,
  p_join_method                public.group_join_method,
  p_audience_profile_types     public.profile_type[],
  p_default_notification_level public.group_notification_level,
  p_identity_policy            public.group_identity_policy,
  p_posting_policy             public.group_posting_policy,
  p_hide_staff_roles           boolean
)
  RETURNS TABLE (
    name                       text,
    description                text,
    visibility                 public.group_visibility,
    join_method                public.group_join_method,
    audience_profile_types     public.profile_type[],
    default_notification_level public.group_notification_level,
    identity_policy            public.group_identity_policy,
    posting_policy             public.group_posting_policy,
    hide_staff_roles           boolean,
    updated_at                 timestamp with time zone
  )
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

REVOKE ALL
  ON FUNCTION
    "public"."update_group_settings"(uuid, text, text, public.group_visibility, public.group_join_method, public.profile_type[], public.group_notification_level,
    public.group_identity_policy, public.group_posting_policy, boolean)
  FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.update_official_group_eligibility (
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
  target_group public.groups;
begin
  -- 가입 대상은 대량 가입·제거를 일으키므로 그룹 역할이 아니라 앱 관리자 권한으로 바꾼다(§7.14).
  perform private.require_app_admin();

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
$function$;

REVOKE ALL ON FUNCTION "public"."update_official_group_eligibility"(uuid, public.group_eligibility, public.profile_type[], smallint[]) FROM PUBLIC, "anon", "service_role";

ALTER TABLE "public"."groups"
  ADD CONSTRAINT "groups_audience_not_empty"
    CHECK (((audience_profile_types IS NULL) OR ((cardinality(audience_profile_types) > 0) AND (array_position(audience_profile_types, NULL::public.profile_type) IS NULL))));

ALTER TABLE "public"."groups"
  ADD CONSTRAINT "groups_eligible_cohorts_valid"
    CHECK
    (((eligible_cohorts IS NULL) OR ((cardinality(eligible_cohorts) > 0) AND (array_position(eligible_cohorts, NULL::smallint) IS NULL) AND (1 <= ALL (eligible_cohorts)) AND (100
    >= ALL (eligible_cohorts)))));

ALTER TABLE "public"."groups"
  ADD CONSTRAINT "groups_eligible_profile_types_not_empty"
    CHECK (((eligible_profile_types IS NULL) OR ((cardinality(eligible_profile_types) > 0) AND (array_position(eligible_profile_types, NULL::public.profile_type) IS NULL))));

ALTER TABLE "public"."groups"
  ADD CONSTRAINT "groups_kind_policy"
    CHECK ((((kind = 'official'::public.group_kind) AND (visibility IS NULL) AND (join_method IS NULL) AND (audience_profile_types IS NULL) AND (eligibility IS
    NOT NULL) AND ((eligibility = 'profile_types'::public.group_eligibility) = (eligible_profile_types IS
    NOT NULL)) AND ((eligibility = 'cohorts'::public.group_eligibility) = (eligible_cohorts IS NOT NULL))) OR ((kind = 'unofficial'::public.group_kind) AND (visibility IS
    NOT NULL) AND (join_method IS
    NOT NULL) AND (eligibility IS NULL) AND (eligible_profile_types IS NULL) AND (eligible_cohorts IS NULL) AND
    ((visibility = 'public'::public.group_visibility) OR (join_method = 'approval'::public.group_join_method)) AND
    ((visibility = 'public'::public.group_visibility) = (audience_profile_types IS NOT NULL)))));

CREATE INDEX groups_discovery_idx ON public.groups USING btree (member_count DESC, id)
  WHERE ((kind = 'unofficial'::public.group_kind) AND (visibility = 'public'::public.group_visibility));

CREATE INDEX groups_search_name_trgm_idx ON public.groups USING gin (search_name extensions.gin_trgm_ops)
  WHERE ((kind = 'unofficial'::public.group_kind) AND (visibility = 'public'::public.group_visibility));

CREATE TRIGGER groups_notify_changed
  AFTER UPDATE OF visibility, join_method, audience_profile_types, identity_policy, posting_policy, hide_staff_roles ON public.groups
  FOR EACH ROW
  EXECUTE FUNCTION private.notify_group_changed();

CREATE TRIGGER profiles_sync_official_memberships
  AFTER INSERT OR UPDATE OF status, TYPE, cohort, is_returning_student, deleted_at ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION private.sync_profile_official_memberships();

CREATE POLICY "group_memberships_join_open" ON "public"."group_memberships"
  FOR INSERT
  TO "authenticated"
  WITH CHECK (((profile_id = private.current_profile_id()) AND (role = 'member'::public.group_member_role) AND (EXISTS ( SELECT 1
   FROM (public.profiles profile
     JOIN public.groups group_record ON ((group_record.id = group_memberships.group_id)))
  WHERE
    ((profile.id = group_memberships.profile_id) AND (group_record.kind = 'unofficial'::public.group_kind) AND (group_record.visibility = 'public'::public.group_visibility) AND
    (group_record.join_method = 'open'::public.group_join_method) AND (profile.type = ANY (group_record.audience_profile_types)))))));

CREATE POLICY "groups_select_visible" ON "public"."groups"
  FOR SELECT
  TO "authenticated"
  USING ((EXISTS ( SELECT 1
   FROM public.profiles profile
  WHERE
    ((profile.id = private.current_profile_id()) AND (((profile.role = 'admin'::public.app_role) AND (groups.kind = 'official'::public.group_kind)) OR ((groups.kind =
    'unofficial'::public.group_kind) AND (groups.visibility = 'public'::public.group_visibility) AND (profile.type = ANY (groups.audience_profile_types))) OR
    private.is_group_member(groups.id))))));

REVOKE ALL ON FUNCTION "private"."normalize_group_audience"(public.group_visibility, public.group_join_method, public.profile_type[]) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."normalize_group_eligibility"(public.group_eligibility, public.profile_type[], smallint[]) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."notify_official_groups_left"(bigint, text[]) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."official_group_eligible"(public.groups, public.profiles) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."sync_official_group_members"(uuid) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."sync_profile_official_memberships"() FROM PUBLIC;

GRANT EXECUTE
  ON FUNCTION
    "public"."create_group"(public.group_kind, text, text, text, public.group_visibility, public.group_join_method, public.profile_type[], public.group_eligibility,
    public.profile_type[], smallint[], public.group_notification_level, public.group_identity_policy, public.group_posting_policy, boolean)
  TO "authenticated";

REVOKE ALL
  ON FUNCTION
    "public"."create_group"(public.group_kind, text, text, text, public.group_visibility, public.group_join_method, public.profile_type[], public.group_eligibility,
    public.profile_type[], smallint[], public.group_notification_level, public.group_identity_policy, public.group_posting_policy, boolean)
  FROM "postgres";

GRANT EXECUTE
  ON FUNCTION
    "public"."create_group"(public.group_kind, text, text, text, public.group_visibility, public.group_join_method, public.profile_type[], public.group_eligibility,
    public.profile_type[], smallint[], public.group_notification_level, public.group_identity_policy, public.group_posting_policy, boolean)
  TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."discover_groups"(text, boolean, smallint, bigint, uuid, integer) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."discover_groups"(text, boolean, smallint, bigint, uuid, integer) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."discover_groups"(text, boolean, smallint, bigint, uuid, integer) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."get_group_invite_preview"(text) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."get_group_invite_preview"(text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."get_group_invite_preview"(text) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."get_group_link_preview"(text) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."get_group_link_preview"(text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."get_group_link_preview"(text) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."preview_official_group_eligibility"(uuid, public.group_eligibility, public.profile_type[], smallint[]) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."preview_official_group_eligibility"(uuid, public.group_eligibility, public.profile_type[], smallint[]) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."preview_official_group_eligibility"(uuid, public.group_eligibility, public.profile_type[], smallint[]) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."set_my_group_notification_level"(uuid, public.group_notification_level) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."set_my_group_notification_level"(uuid, public.group_notification_level) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."set_my_group_notification_level"(uuid, public.group_notification_level) TO "postgres";

GRANT EXECUTE
  ON FUNCTION
    "public"."update_group_settings"(uuid, text, text, public.group_visibility, public.group_join_method, public.profile_type[], public.group_notification_level,
    public.group_identity_policy, public.group_posting_policy, boolean)
  TO "authenticated";

REVOKE ALL
  ON FUNCTION
    "public"."update_group_settings"(uuid, text, text, public.group_visibility, public.group_join_method, public.profile_type[], public.group_notification_level,
    public.group_identity_policy, public.group_posting_policy, boolean)
  FROM "postgres";

GRANT EXECUTE
  ON FUNCTION
    "public"."update_group_settings"(uuid, text, text, public.group_visibility, public.group_join_method, public.profile_type[], public.group_notification_level,
    public.group_identity_policy, public.group_posting_policy, boolean)
  TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."update_official_group_eligibility"(uuid, public.group_eligibility, public.profile_type[], smallint[]) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."update_official_group_eligibility"(uuid, public.group_eligibility, public.profile_type[], smallint[]) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."update_official_group_eligibility"(uuid, public.group_eligibility, public.profile_type[], smallint[]) TO "postgres";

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

  -- 공식 그룹에서 대상 밖에 남을 수 있는 사람은 소유자뿐이다. 소유권을 넘긴 사람이 대상 밖이면
  -- 여기서 빠진다(§7.1).
  if exists (select 1 from public.groups where id = p_group_id and kind = 'official') then
    perform private.sync_official_group_members(p_group_id);
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_my_group_last_posted_at()
  RETURNS TABLE (
    group_id       uuid,
    last_posted_at timestamp with time zone
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  caller_id bigint := private.current_profile_id();
begin
  if auth.uid() is null or caller_id is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;

  return query
  select membership.group_id, (
    select post.published_at
    from public.posts as post
    where post.group_id = membership.group_id
      and post.kind = 'group'
      and post.published_at is not null
    order by post.published_at desc
    limit 1
  )
  from public.group_memberships as membership
  where membership.profile_id = caller_id;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."get_my_group_last_posted_at"() FROM PUBLIC, "anon", "service_role";

GRANT EXECUTE ON FUNCTION "public"."get_my_group_last_posted_at"() TO "authenticated";

REVOKE ALL ON FUNCTION "public"."get_my_group_last_posted_at"() FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."get_my_group_last_posted_at"() TO "postgres";

DROP TRIGGER "group_memberships_prepare_notification_preferences" ON "public"."group_memberships";

DROP FUNCTION "private"."prepare_group_notification_preferences"();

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
    and (
      p_notification.category = 'moderation'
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

CREATE OR REPLACE FUNCTION private.notify_post_published()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  actor_profile_id bigint := private.current_profile_id();
  actor_profile public.profiles;
  actor_identity public.notification_actor_identity := new.author_identity::text::public.notification_actor_identity;
  recipient record;
begin
  if new.published_at is null or (tg_op = 'UPDATE' and old.published_at is not null)
    or (new.kind = 'profile' and new.visibility = 'private') then
    return new;
  end if;
  if actor_profile_id is null then return new; end if;
  select profile.* into actor_profile
  from public.profiles as profile where profile.id = actor_profile_id;

  if new.kind = 'group' then
    for recipient in
      select membership.profile_id
      from public.group_memberships as membership
      join public.groups as group_record on group_record.id = membership.group_id
      where membership.group_id = new.group_id
        and coalesce(membership.notification_level, group_record.default_notification_level) = 'all'
    loop
      perform private.emit_notification(
        'group-post:' || new.id::text || ':recipient:' || recipient.profile_id::text,
        recipient.profile_id, 'group_posted', 'low', 'group', actor_identity,
        actor_profile_id,
        case actor_identity
          when 'identified' then coalesce(actor_profile.name, '탈퇴한 사용자')
          when 'anonymous' then '익명'
          else '운영진'
        end,
        case when actor_identity = 'identified' then actor_profile.avatar_path end,
        new.title, new.group_id, new.id
      );
    end loop;
    -- 초안에 멘션을 넣고 나중에 게시하면 멘션 행은 이미 있고 새 INSERT가 없어 트리거가
    -- 돌지 않을 수 있다. 게시되는 이 순간이 그 알림의 유일한 자리다.
    perform private.emit_post_mention_notifications(new.id);
  elsif new.timeline_profile_id <> actor_profile_id then
    perform private.emit_notification(
      'timeline-post:' || new.id::text,
      new.timeline_profile_id, 'timeline_posted', 'normal', 'timeline', 'identified',
      actor_profile_id, coalesce(actor_profile.name, '탈퇴한 사용자'), actor_profile.avatar_path,
      '내 타임라인에 새 게시물이 등록되었습니다.', null, new.id, null,
      new.timeline_profile_id
    );
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.set_my_group_notification_level (
  p_group_id uuid,
  p_level    public.group_notification_level
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  if auth.uid() is null or private.current_profile_id() is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;
  update public.group_memberships
  set notification_level = p_level
  where group_id = p_group_id and profile_id = private.current_profile_id();
  if not found then
    raise exception 'group membership required' using errcode = '42501';
  end if;
end;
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
  if group_record.kind = 'official'
    and private.current_profile_id() is not null
    and private.current_profile_id() is distinct from new.profile_id then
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

CREATE OR REPLACE FUNCTION public.create_group (
  p_kind                       public.group_kind,
  p_name                       text,
  p_description                text                            DEFAULT ''::text,
  p_slug                       text                            DEFAULT NULL::text,
  p_visibility                 public.group_visibility         DEFAULT NULL::public.group_visibility,
  p_join_method                public.group_join_method        DEFAULT NULL::public.group_join_method,
  p_audience_profile_types     public.profile_type[]           DEFAULT NULL::public.profile_type[],
  p_eligibility                public.group_eligibility        DEFAULT NULL::public.group_eligibility,
  p_eligible_profile_types     public.profile_type[]           DEFAULT NULL::public.profile_type[],
  p_eligible_cohorts           smallint[]                      DEFAULT NULL::smallint[],
  p_default_notification_level public.group_notification_level DEFAULT 'all'::public.group_notification_level,
  p_identity_policy            public.group_identity_policy    DEFAULT 'optional_anonymous'::public.group_identity_policy,
  p_posting_policy             public.group_posting_policy     DEFAULT 'members'::public.group_posting_policy,
  p_hide_staff_roles           boolean                         DEFAULT false
)
  RETURNS TABLE (
    group_id uuid,
    slug     text
  )
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
  -- 잠금 순서를 맞춘다.
  if exists (select 1 from public.groups where id = p_group_id and kind = 'official') then
    perform pg_catalog.pg_advisory_xact_lock(4815162342);
  end if;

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

  -- 공식 그룹에서 대상 밖에 남을 수 있는 사람은 소유자뿐이다. 소유권을 넘긴 사람이 대상 밖이면
  -- 여기서 빠진다(§7.1).
  if exists (select 1 from public.groups where id = p_group_id and kind = 'official') then
    perform private.sync_official_group_members(p_group_id);
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public.update_official_group_eligibility (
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
  target_group public.groups;
begin
  -- 가입 대상은 대량 가입·제거를 일으키므로 그룹 역할이 아니라 앱 관리자 권한으로 바꾼다(§7.14).
  perform private.require_app_admin();

  -- 프로필 동기화는 이 잠금을 먼저 잡고 멤버 수 갱신으로 그룹 행을 나중에 잠근다. 같은 순서로 잡아야
  -- 동시에 돌 때 교착에 빠지지 않는다.
  perform pg_catalog.pg_advisory_xact_lock(4815162342);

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
$function$;

DROP TRIGGER "profiles_sync_official_memberships" ON "public"."profiles";

CREATE OR REPLACE FUNCTION private.initialize_group_memberships()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
    perform pg_catalog.pg_advisory_xact_lock(4815162342);

    insert into public.group_memberships (group_id, profile_id, role)
    select new.id, profile.id,
      case when profile.role = 'admin' then 'admin' else 'member' end::public.group_member_role
    from public.profiles as profile
    where private.official_group_eligible(new, profile)
    on conflict on constraint group_memberships_pkey do nothing;
  end if;

  insert into public.group_memberships (group_id, profile_id, role)
  values (new.id, creator.id, 'owner')
  on conflict on constraint group_memberships_pkey do update set role = excluded.role;

  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION private.official_group_eligible (
  p_group   public.groups,
  p_profile public.profiles
)
  RETURNS boolean
  LANGUAGE sql
  IMMUTABLE
  SET search_path TO ''
  AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.sync_official_group_members (
  p_group_id uuid,
  OUT        added_count bigint,
  OUT        removed_count bigint
)
  RETURNS record
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  target_group public.groups;
  removed record;
begin
  perform pg_catalog.pg_advisory_xact_lock(4815162342);

  select group_record.* into target_group
  from public.groups as group_record
  where group_record.id = p_group_id and group_record.kind = 'official';

  if target_group.id is null then
    raise exception 'official group not found' using errcode = 'P0002';
  end if;

  insert into public.group_memberships (group_id, profile_id, role)
  select target_group.id, profile.id,
    case when profile.role = 'admin' then 'admin' else 'member' end::public.group_member_role
  from public.profiles as profile
  where private.official_group_eligible(target_group, profile)
  on conflict on constraint group_memberships_pkey do nothing;
  get diagnostics added_count = row_count;

  -- 멤버십은 가입 대상을 양방향으로 따른다. 소유자만 대상 밖에 남는다(§7.1).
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
$function$;

CREATE OR REPLACE FUNCTION private.sync_profile_official_memberships()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  removed_group_names text[];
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

  perform pg_catalog.pg_advisory_xact_lock(4815162342);

  if new.status = 'accepted' and new.deleted_at is null then
    -- 앱 관리자는 모든 공식 그룹의 그룹 관리자다(ADR-0004). 물러나면 그 관리자 역할을 거두고 아래의
    -- 대상 판정으로 남길지 정한다. 소유자는 건드리지 않는다.
    if new.role = 'admin' then
      update public.group_memberships as membership
      set role = 'admin'
      from public.groups as group_record
      where membership.group_id = group_record.id
        and membership.profile_id = new.id
        and group_record.kind = 'official'
        and membership.role in ('manager', 'member');
    elsif tg_op = 'UPDATE' and old.role = 'admin' then
      update public.group_memberships as membership
      set role = 'member'
      from public.groups as group_record
      where membership.group_id = group_record.id
        and membership.profile_id = new.id
        and group_record.kind = 'official'
        and membership.role = 'admin';
    end if;

    insert into public.group_memberships (group_id, profile_id, role)
    select group_record.id, new.id,
      case when new.role = 'admin' then 'admin' else 'member' end::public.group_member_role
    from public.groups as group_record
    where private.official_group_eligible(group_record, new)
    on conflict on constraint group_memberships_pkey do nothing;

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

    if removed_group_names is not null then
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

CREATE OR REPLACE FUNCTION public.update_group_member_role (
  p_group_id      uuid,
  p_membership_id uuid,
  p_role          public.group_member_role
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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

  -- 공식 그룹에서 앱 관리자의 관리자 역할은 앱 관리자 권한에서 나온다. 강등해도 다음 동기화가
  -- 되돌리므로 바꾸지 못하게 한다(ADR-0004).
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
$function$;

CREATE TRIGGER profiles_sync_official_memberships
  AFTER INSERT OR UPDATE OF status, TYPE, cohort, is_returning_student, deleted_at, ROLE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION private.sync_profile_official_memberships();

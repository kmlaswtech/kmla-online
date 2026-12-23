-- Declarative schema source of truth. Edit this file first, then generate and manually review the migration.

create type public.notification_importance as enum ('low', 'normal', 'high');
alter type public.notification_importance owner to postgres;

create type public.notification_category as enum (
  'content', 'timeline', 'group', 'account', 'school', 'moderation', 'poke'
);
alter type public.notification_category owner to postgres;

create type public.notification_actor_identity as enum (
  'identified', 'anonymous', 'staff', 'system'
);
alter type public.notification_actor_identity owner to postgres;

create type public.notification_kind as enum (
  'post_commented',
  'comment_replied',
  'post_reacted',
  'comment_reacted',
  'timeline_posted',
  'timeline_post_deleted',
  'group_posted',
  'group_join_requested',
  'group_join_approved',
  'group_join_rejected',
  'group_role_changed',
  'group_ownership_transferred',
  'official_group_joined',
  'official_group_left',
  'group_policy_changed',
  'group_deleted',
  'post_moderated',
  'comment_moderated',
  'anonymous_activity_restricted',
  'application_submitted',
  'account_approved',
  'account_rejected',
  'account_blocked',
  'account_unblocked',
  'app_admin_granted',
  'app_admin_revoked',
  'gongang_manager_granted',
  'gongang_manager_revoked',
  'gongang_preempted',
  'post_mentioned',
  'comment_mentioned',
  'poked',
  'group_kind_changed',
  'profile_graduated'
);
alter type public.notification_kind owner to postgres;

create type private.notification_delivery_channel as enum ('web_push', 'email');
alter type private.notification_delivery_channel owner to postgres;

create type private.notification_delivery_status as enum (
  'pending', 'leased', 'sent', 'suppressed', 'dead'
);
alter type private.notification_delivery_status owner to postgres;

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_profile_id bigint not null references public.profiles(id) on delete cascade,
  kind public.notification_kind not null,
  importance public.notification_importance not null,
  category public.notification_category not null,
  actor_identity public.notification_actor_identity not null,
  actor_profile_id bigint references public.profiles(id) on delete set null,
  actor_display_name text,
  actor_avatar_path text,
  actor_count integer not null default 1,
  group_id uuid references public.groups(id) on delete set null,
  -- 대상이 사라진 알림은 갈 곳이 없다. 게시물과 댓글이 하드 삭제로 바뀌었으므로 그 알림도 함께
  -- 지운다(삭제 및 보존 정책 §5.5). 게시물 운영 조치 알림은 post_id 없이 그룹 ID만 실어 "내 글이
  -- 삭제되었다"는 알림이 이 CASCADE에 걸리지 않는다. 댓글 운영 조치 알림은 댓글이 달린 글의 post_id를
  -- 실으므로, 그 글까지 지워지면 함께 사라진다.
  post_id uuid references public.posts(id) on delete cascade,
  comment_id uuid references public.post_comments(id) on delete cascade,
  target_profile_id bigint references public.profiles(id) on delete set null,
  reservation_id bigint references public.utility_reservations(id) on delete set null,
  title text not null,
  detail text,
  restriction_expires_at timestamptz,
  created_at timestamptz not null default now(),
  last_activity_at timestamptz not null default now(),
  read_at timestamptz,
  constraint notifications_actor_count_positive check (actor_count >= 1),
  constraint notifications_actor_shape check (
    (actor_identity = 'identified' and actor_profile_id is not null)
    or (actor_identity <> 'identified' and actor_profile_id is null)
  ),
  constraint notifications_title_length check (
    char_length(btrim(title)) between 1 and 160
  ),
  constraint notifications_detail_length check (
    detail is null or (detail = btrim(detail) and char_length(detail) >= 1 and char_length(detail) <= 300)
  ),
  constraint notifications_restriction_shape check (
    restriction_expires_at is null or kind = 'anonymous_activity_restricted'
  ),
  constraint notifications_activity_order check (
    last_activity_at >= created_at and (read_at is null or read_at >= created_at)
  )
);
alter table public.notifications owner to postgres;

create index notifications_recipient_page_idx
on public.notifications (recipient_profile_id, last_activity_at desc, id desc);
create index notifications_recent_unread_idx
on public.notifications (recipient_profile_id, last_activity_at desc)
where read_at is null;
-- Posts and comments are hard-deleted; these keep the ON DELETE CASCADE lookups off a sequential scan.
create index notifications_post_idx
on public.notifications (post_id)
where post_id is not null;
create index notifications_comment_idx
on public.notifications (comment_id)
where comment_id is not null;
-- 탈퇴가 다른 회원 알림에 복사된 이름을 지울 때 쓴다. 탈퇴 트랜잭션이 프로필과 멤버십을 잠근 채라
-- 전체 스캔으로 잠금이 길어지지 않게 한다.
create index notifications_actor_idx
on public.notifications (actor_profile_id)
where actor_profile_id is not null;

create table public.notification_preferences (
  profile_id bigint primary key references public.profiles(id) on delete cascade,
  content_push_enabled boolean not null default true,
  timeline_push_enabled boolean not null default true,
  group_push_enabled boolean not null default true,
  account_push_enabled boolean not null default true,
  school_push_enabled boolean not null default true,
  -- 콕 찌르기(기능 명세 §14.14).
  poke_push_enabled boolean not null default true,
  -- `알림에 메시지 내용 가리기`(기능 명세 §13.17). 켜면 메시지 Push에 본문 대신 안내 문구를 쓴다.
  message_preview_hidden boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.notification_preferences owner to postgres;

-- 멤버가 고른 그룹 알림 수준(§7.16). 비어 있으면 그룹의 알림 기본값을 따르므로, 기본값을 바꾸면
-- 고르지 않은 멤버에게 바로 적용된다(§7.14). 실제 수준은 `coalesce(멤버 값, 그룹 기본값)`이다.
alter table public.group_memberships
  add column notification_level public.group_notification_level;

create table private.web_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  profile_id bigint not null references public.profiles(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  expiration_time timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Push service가 404/410으로 끝났다고 답한 시각. 행을 바로 지우면 outbox와 시도 기록이
  -- cascade로 함께 사라져 진단할 근거가 없어지고, 같은 endpoint가 다시 등록돼도 죽은 줄
  -- 모른다. 그래서 표시만 하고 보관 기간이 지나면 정리한다.
  gone_at timestamptz,
  constraint web_push_subscriptions_endpoint_length check (
    char_length(endpoint) between 12 and 2048
  ),
  constraint web_push_subscriptions_key_length check (
    char_length(p256dh) >= 20 and char_length(p256dh) <= 256
      and char_length(auth) >= 8 and char_length(auth) <= 128
  )
);
alter table private.web_push_subscriptions owner to postgres;
create index web_push_subscriptions_profile_idx
on private.web_push_subscriptions (profile_id, created_at);

create table private.notification_event_keys (
  event_key text primary key,
  notification_id uuid references public.notifications(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint notification_event_keys_length check (char_length(event_key) between 3 and 300)
);
alter table private.notification_event_keys owner to postgres;
create index notification_event_keys_notification_idx
on private.notification_event_keys (notification_id);

create table private.notification_delivery_outbox (
  id uuid primary key default gen_random_uuid(),
  notification_id uuid references public.notifications(id) on delete cascade,
  recipient_profile_id bigint not null references public.profiles(id) on delete cascade,
  subscription_id uuid references private.web_push_subscriptions(id) on delete cascade,
  channel private.notification_delivery_channel not null,
  status private.notification_delivery_status not null default 'pending',
  recipient_email text,
  -- 이용 정지 이메일(§16.11). 정지된 사람은 알림함을 볼 수 없으므로 알림 행 없이 이메일만 보낸다.
  suspension_id bigint references private.profile_suspensions(id) on delete cascade,
  suspension_event text,
  available_at timestamptz not null default now(),
  attempt_count integer not null default 0,
  lease_id uuid,
  lease_expires_at timestamptz,
  last_status_code integer,
  last_error_code text,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  -- 이 Push를 일으킨 활동의 event key. 집계된 답글 알림은 한 행으로 답글마다 Push를 보내므로(기능
  -- 명세 §14.9) 중복은 알림 행이 아니라 활동 단위로 막는다. 이 열이 생기기 전의 행은 비어 있고,
  -- 알림 보존 기간이 지나면 알림과 함께 사라진다.
  notification_event_key text,
  constraint notification_delivery_outbox_attempts check (attempt_count between 0 and 10),
  constraint notification_delivery_outbox_channel_shape check (
    (channel = 'web_push' and subscription_id is not null and recipient_email is null)
    or (channel = 'email' and subscription_id is null and recipient_email is not null)
  ),
  constraint notification_delivery_outbox_suspension_shape check (
    (suspension_id is null and suspension_event is null)
    or (suspension_id is not null and suspension_event in ('suspended', 'lifted') and channel = 'email')
  ),
  constraint notification_delivery_outbox_lease_shape check (
    (status = 'leased' and lease_id is not null and lease_expires_at is not null)
    or (status <> 'leased' and lease_id is null and lease_expires_at is null)
  ),
  constraint notification_delivery_outbox_completion_shape check (
    (status in ('sent', 'suppressed', 'dead')) = (completed_at is not null)
  )
);
alter table private.notification_delivery_outbox owner to postgres;
create unique index notification_delivery_suspension_unique_idx
on private.notification_delivery_outbox (suspension_id, suspension_event)
where suspension_id is not null;
create unique index notification_delivery_push_unique_idx
on private.notification_delivery_outbox (notification_id, subscription_id, notification_event_key)
where channel = 'web_push';
create unique index notification_delivery_email_unique_idx
on private.notification_delivery_outbox (notification_id, channel)
where channel = 'email';
create index notification_delivery_claim_idx
on private.notification_delivery_outbox (available_at, created_at, id)
where status in ('pending', 'leased');
-- 위 unique 인덱스는 channel 부분 인덱스라 알림 삭제 cascade 조회에 쓰이지 않는다.
create index notification_delivery_outbox_notification_idx
on private.notification_delivery_outbox (notification_id)
where notification_id is not null;

create table private.notification_delivery_attempts (
  id bigint generated always as identity primary key,
  delivery_id uuid not null references private.notification_delivery_outbox(id) on delete cascade,
  attempted_at timestamptz not null default now(),
  outcome text not null,
  status_code integer,
  error_code text,
  constraint notification_delivery_attempts_outcome check (
    outcome in ('sent', 'suppressed', 'retry', 'dead', 'gone')
  )
);
alter table private.notification_delivery_attempts owner to postgres;
create index notification_delivery_attempts_delivery_idx
on private.notification_delivery_attempts (delivery_id);

create or replace function private.notification_push_allowed(
  p_notification public.notifications,
  p_subscription_created_at timestamptz,
  p_subscription_expiration_time timestamptz
) returns boolean
language sql stable security definer
set search_path = ''
as $$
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
$$;
alter function private.notification_push_allowed(public.notifications, timestamptz, timestamptz) owner to postgres;

create or replace function private.notification_delivery_allowed(
  p_delivery private.notification_delivery_outbox
) returns boolean
language sql stable security definer
set search_path = ''
as $$
  -- 메시지 Push는 발송 직전 확인이 따로 있다(메시지 기술 설계, 알림 기술 설계 §11.3).
  -- 정지 기간에는 정지 이메일 말고는 보내지 않는다. 정지 전에 쌓인 Push도 여기서 걸러진다.
  select case
    -- 정지 메일은 그 정지가 아직 유효할 때만 보낸다. 바로 해제했거나 만료된 뒤 재시도로 늦게 나가지 않게 한다.
    when p_delivery.suspension_id is not null then p_delivery.suspension_event = 'lifted'
      or exists (
        select 1
        from private.profile_suspensions as suspension
        where suspension.id = p_delivery.suspension_id
          and suspension.ended_at is null
          and (suspension.expires_at is null or suspension.expires_at > now())
      )
    when private.profile_suspended(p_delivery.recipient_profile_id) then false
    when p_delivery.message_event = 'deleted'
    then private.message_deleted_delivery_allowed(p_delivery)
    when p_delivery.message_event = 'reaction'
    then private.message_reaction_delivery_allowed(p_delivery)
    when p_delivery.message_id is not null
    then private.message_delivery_allowed(p_delivery)
    else p_delivery.channel = 'email'
    or exists (
      select 1
      from public.notifications as notification
      join private.web_push_subscriptions as subscription
        on subscription.id = p_delivery.subscription_id
      where notification.id = p_delivery.notification_id
        and subscription.profile_id = p_delivery.recipient_profile_id
        and subscription.gone_at is null
        and private.notification_push_allowed(
          notification, subscription.created_at, subscription.expiration_time
        )
        and (
          notification.category = 'moderation'
          or notification.kind in (
            'group_deleted', 'group_join_rejected',
            'account_approved', 'account_rejected', 'account_blocked', 'account_unblocked'
          )
          or (
            notification.post_id is not null
            and exists (
              select 1
              from public.posts as post
              where post.id = notification.post_id
                and (
                  (post.kind = 'group' and exists (
                    select 1 from public.group_memberships as membership
                    where membership.group_id = post.group_id
                      and membership.profile_id = p_delivery.recipient_profile_id
                  ))
                  or (post.kind = 'profile' and post.visibility = 'public')
                )
            )
          )
          or (
            notification.post_id is null
            and notification.group_id is not null
            and exists (
              select 1 from public.group_memberships as membership
              join public.groups as group_record on group_record.id = membership.group_id
              where membership.group_id = notification.group_id
                and membership.profile_id = p_delivery.recipient_profile_id
            )
          )
          or (notification.post_id is null and notification.group_id is null)
        )
    )
  end;
$$;
alter function private.notification_delivery_allowed(private.notification_delivery_outbox) owner to postgres;

create or replace function private.enqueue_notification_push(
  p_notification_id uuid,
  p_event_key text
) returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  target public.notifications;
  inserted_count integer;
begin
  -- 중복 방지 unique index는 event key 단위다. 빈 key는 index가 서로 다르게 보므로 막지 못한다.
  if p_event_key is null then
    raise exception 'notification push requires its event key' using errcode = '22023';
  end if;
  select notification.* into target
  from public.notifications as notification
  where notification.id = p_notification_id;

  if target.id is null then
    return 0;
  end if;

  insert into private.notification_delivery_outbox (
    notification_id, recipient_profile_id, subscription_id, channel, notification_event_key
  )
  select target.id, target.recipient_profile_id, subscription.id, 'web_push', p_event_key
  from private.web_push_subscriptions as subscription
  where subscription.profile_id = target.recipient_profile_id
    and subscription.gone_at is null
    and private.notification_push_allowed(
      target, subscription.created_at, subscription.expiration_time
    )
  on conflict do nothing;

  get diagnostics inserted_count = row_count;
  return inserted_count;
end;
$$;
alter function private.enqueue_notification_push(uuid, text) owner to postgres;

create or replace function private.enqueue_notification_email(
  p_notification_id uuid,
  p_recipient_email text
) returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  if nullif(btrim(p_recipient_email), '') is null then
    return false;
  end if;

  insert into private.notification_delivery_outbox (
    notification_id, recipient_profile_id, channel, recipient_email
  )
  select notification.id, notification.recipient_profile_id, 'email', btrim(p_recipient_email)
  from public.notifications as notification
  where notification.id = p_notification_id
  on conflict do nothing;
  return found;
end;
$$;
alter function private.enqueue_notification_email(uuid, text) owner to postgres;

create or replace function private.enqueue_suspension_email(
  p_suspension_id bigint,
  p_event text
) returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into private.notification_delivery_outbox (
    recipient_profile_id, channel, recipient_email, suspension_id, suspension_event
  )
  select suspension.profile_id, 'email', btrim(user_record.email), suspension.id, p_event
  from private.profile_suspensions as suspension
  join public.profiles as profile on profile.id = suspension.profile_id
  join auth.users as user_record on user_record.id = profile.auth_user_id
  where suspension.id = p_suspension_id
    and nullif(btrim(user_record.email), '') is not null
  on conflict do nothing;
  return found;
end;
$$;
alter function private.enqueue_suspension_email(bigint, text) owner to postgres;

create or replace function private.emit_notification(
  p_event_key text,
  p_recipient_profile_id bigint,
  p_kind public.notification_kind,
  p_importance public.notification_importance,
  p_category public.notification_category,
  p_actor_identity public.notification_actor_identity,
  p_actor_profile_id bigint,
  p_actor_display_name text,
  p_actor_avatar_path text,
  p_title text,
  p_group_id uuid default null,
  p_post_id uuid default null,
  p_comment_id uuid default null,
  p_target_profile_id bigint default null,
  p_reservation_id bigint default null,
  p_aggregate_key text default null
) returns uuid
language plpgsql security definer
set search_path = ''
as $$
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
$$;
alter function private.emit_notification(
  text, bigint, public.notification_kind, public.notification_importance,
  public.notification_category, public.notification_actor_identity, bigint,
  text, text, text, uuid, uuid, uuid, bigint, bigint, text
) owner to postgres;

create or replace function public.list_my_notifications(
  p_before_last_activity_at timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 20
) returns table (
  id uuid,
  kind public.notification_kind,
  importance public.notification_importance,
  category public.notification_category,
  actor_identity public.notification_actor_identity,
  actor_display_name text,
  actor_avatar_path text,
  actor_count integer,
  group_id uuid,
  group_name text,
  post_id uuid,
  comment_id uuid,
  target_profile_id bigint,
  reservation_id bigint,
  title text,
  detail text,
  comment_excerpt text,
  reaction public.post_reaction,
  restriction_expires_at timestamptz,
  created_at timestamptz,
  last_activity_at timestamptz,
  read_at timestamptz
)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  caller_profile_id bigint := private.current_profile_id();
begin
  if auth.uid() is null or caller_profile_id is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;
  if p_limit not between 1 and 50 then
    raise exception 'notification page limit must be between 1 and 50' using errcode = '22023';
  end if;
  if (p_before_last_activity_at is null) <> (p_before_id is null) then
    raise exception 'notification cursor must be complete' using errcode = '22023';
  end if;

  -- 알림함 한 행은 "어디서 온 소식인가"를 말해야 한다. 특히 그룹 새 게시물 알림의 제목은
  -- 게시물 제목 그대로라서, 그룹 이름이 없으면 어느 그룹 글인지 알 방법이 없다.
  -- 이미 recipient 본인의 알림만 돌려주고 그 행이 group_id를 들고 있으므로 이름을 함께
  -- 내보내도 새로 드러나는 정보는 없다.
  --
  -- 그룹 삭제 알림만 그룹 이름을 제목에 싣는다. 그룹 행이 하드 삭제로 사라지면 여기에서
  -- 이름을 붙일 수 없기 때문이다(삭제 및 보존 정책 §5.2). 이름이 비는 경우는 그 알림과
  -- 애초에 그룹과 무관한 알림뿐이다.
  --
  -- 댓글·답글 알림은 그 댓글 본문을, 반응 알림은 표시된 사람(가장 최근 반응자)이 지금 남겨 둔
  -- 반응 종류를 함께 돌려준다(기능 명세 §14.3). 알림 행에 복사해 두지 않고 읽을 때 붙이는
  -- 이유는 댓글이 수정·삭제되거나 반응이 바뀐 뒤에도 옛 원문이 알림에 남지 않게 하려는 것이다.
  -- 본문은 수신자가 지금 그 게시물을 읽을 수 있을 때만 싣는다 -- 그룹을 나간 뒤에도 그 그룹의
  -- 댓글이 알림함으로 새어 나오면 안 된다. 제목은 여전히 `title`이며 Push에도 그것만 쓴다.
  return query
  select notification.id, notification.kind, notification.importance,
    notification.category, notification.actor_identity,
    notification.actor_display_name, notification.actor_avatar_path,
    notification.actor_count, notification.group_id, notification_group.name,
    notification.post_id,
    notification.comment_id, notification.target_profile_id,
    notification.reservation_id,
    notification.title, notification.detail,
    case when notification.kind in ('post_commented', 'comment_replied') then
      case when notification_comment.deleted_at is null
        and private.can_read_post(notification_comment.post_id)
        then nullif(left(btrim(notification_comment.body), 200), '')
      end
    end,
    case notification.kind
      when 'post_reacted' then (
        select reaction.reaction from public.post_reactions as reaction
        where reaction.post_id = notification.post_id
          and reaction.profile_id = notification.actor_profile_id
      )
      when 'comment_reacted' then (
        select reaction.reaction from public.comment_reactions as reaction
        where reaction.comment_id = notification.comment_id
          and reaction.profile_id = notification.actor_profile_id
      )
    end,
    notification.restriction_expires_at,
    notification.created_at, notification.last_activity_at,
    notification.read_at
  from public.notifications as notification
  left join public.groups as notification_group
    on notification_group.id = notification.group_id
  left join public.post_comments as notification_comment
    on notification_comment.id = notification.comment_id
  where notification.recipient_profile_id = caller_profile_id
    and (
      p_before_last_activity_at is null
      or (notification.last_activity_at, notification.id)
        < (p_before_last_activity_at, p_before_id)
    )
  order by notification.last_activity_at desc, notification.id desc
  limit p_limit;
end;
$$;
alter function public.list_my_notifications(timestamptz, uuid, integer) owner to postgres;

-- 지금 앱은 부르지 않는다. 알림을 열면 resolve_my_notification_destination이 읽음까지 처리한다.
-- 업데이트를 수락하지 않은 PWA가 아직 이 함수를 부르므로, 그 번들이 사라진 뒤의 릴리스에서 지운다.
create or replace function public.mark_my_notification_read(p_notification_id uuid)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or private.current_profile_id() is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;
  update public.notifications
  set read_at = coalesce(read_at, now())
  where id = p_notification_id
    and recipient_profile_id = private.current_profile_id();
  return found;
end;
$$;
alter function public.mark_my_notification_read(uuid) owner to postgres;

create or replace function public.mark_all_my_notifications_read()
returns bigint
language plpgsql security definer
set search_path = ''
as $$
declare
  changed bigint;
begin
  if auth.uid() is null or private.current_profile_id() is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;
  update public.notifications
  set read_at = now()
  where recipient_profile_id = private.current_profile_id() and read_at is null;
  get diagnostics changed = row_count;
  return changed;
end;
$$;
alter function public.mark_all_my_notifications_read() owner to postgres;

-- 게시물 상세를 열었다. 그룹 새 게시물 수에서 그 글을 빼고, 내게 온 그 글의 활동 알림(새 글, 댓글, 답글,
-- 반응, 멘션)을 읽음 처리한다(§14.1). 운영 조치 알림도 post_id를 실을 수 있지만 글을 읽었다고 확인한 것은
-- 아니므로 남긴다. 어디서 열었는지는 따지지 않는다. 열어 둔 동안 집계로 다시 안 읽음이 된 알림은 다음에 열 때 읽는다.
-- 볼 수 없는 글을 넘겨도 바뀌는 것은 호출자 자신의 알림뿐이라 열람 권한은 따로 묻지 않는다.
create or replace function public.mark_post_opened(p_post_id uuid)
returns table (counted_as_new boolean, notifications_read integer)
language plpgsql security definer
set search_path = ''
as $$
declare
  caller_id bigint := private.current_profile_id();
  dropped boolean;
  changed integer;
begin
  if auth.uid() is null or caller_id is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;

  dropped := private.record_post_read(p_post_id, caller_id);

  update public.notifications
  set read_at = now()
  where recipient_profile_id = caller_id
    and post_id = p_post_id
    and read_at is null
    and kind in (
      'group_posted', 'timeline_posted', 'post_commented', 'comment_replied',
      'post_reacted', 'comment_reacted', 'post_mentioned', 'comment_mentioned'
    );
  get diagnostics changed = row_count;

  return query select dropped, changed;
end;
$$;
alter function public.mark_post_opened(uuid) owner to postgres;

create or replace function public.get_my_recent_unread_notification_count()
returns bigint
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or private.current_profile_id() is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;
  return (
    select count(*)
    from public.notifications as notification
    where notification.recipient_profile_id = private.current_profile_id()
      and notification.read_at is null
      and notification.last_activity_at > now() - interval '24 hours'
  );
end;
$$;
alter function public.get_my_recent_unread_notification_count() owner to postgres;

create or replace function public.get_my_notification_preferences()
returns table (
  content_push_enabled boolean,
  timeline_push_enabled boolean,
  group_push_enabled boolean,
  account_push_enabled boolean,
  school_push_enabled boolean,
  message_preview_hidden boolean,
  poke_push_enabled boolean
)
language plpgsql security definer
set search_path = ''
as $$
declare
  caller_profile_id bigint := private.current_profile_id();
begin
  if auth.uid() is null or caller_profile_id is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;
  insert into public.notification_preferences (profile_id)
  values (caller_profile_id)
  on conflict do nothing;
  return query
  select preference.content_push_enabled, preference.timeline_push_enabled,
    preference.group_push_enabled, preference.account_push_enabled,
    preference.school_push_enabled, preference.message_preview_hidden,
    preference.poke_push_enabled
  from public.notification_preferences as preference
  where preference.profile_id = caller_profile_id;
end;
$$;
alter function public.get_my_notification_preferences() owner to postgres;

create or replace function public.update_my_notification_preferences(
  p_content_push_enabled boolean,
  p_timeline_push_enabled boolean,
  p_group_push_enabled boolean,
  p_account_push_enabled boolean,
  p_school_push_enabled boolean,
  -- 콕 찌르기 스위치 이전의 앱은 이 인자를 보내지 않는다. 비어 있으면 저장된 값을 둔다.
  p_poke_push_enabled boolean default null
) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  caller_profile_id bigint := private.current_profile_id();
begin
  if auth.uid() is null or caller_profile_id is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;
  if pg_catalog.num_nonnulls(
    p_content_push_enabled, p_timeline_push_enabled, p_group_push_enabled,
    p_account_push_enabled, p_school_push_enabled
  ) <> 5 then
    raise exception 'notification preferences must not be null' using errcode = '22023';
  end if;
  insert into public.notification_preferences as preference (
    profile_id, content_push_enabled, timeline_push_enabled,
    group_push_enabled, account_push_enabled, school_push_enabled, poke_push_enabled
  ) values (
    caller_profile_id, p_content_push_enabled, p_timeline_push_enabled,
    p_group_push_enabled, p_account_push_enabled, p_school_push_enabled,
    coalesce(p_poke_push_enabled, true)
  ) on conflict (profile_id) do update set
    content_push_enabled = excluded.content_push_enabled,
    timeline_push_enabled = excluded.timeline_push_enabled,
    group_push_enabled = excluded.group_push_enabled,
    account_push_enabled = excluded.account_push_enabled,
    school_push_enabled = excluded.school_push_enabled,
    poke_push_enabled = coalesce(p_poke_push_enabled, preference.poke_push_enabled),
    updated_at = now();
end;
$$;
alter function public.update_my_notification_preferences(boolean, boolean, boolean, boolean, boolean, boolean) owner to postgres;

-- `알림에 메시지 내용 가리기`. 계정의 모든 기기에 적용한다(기능 명세 §13.17).
create or replace function public.set_my_message_preview_hidden(p_hidden boolean)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  caller_profile_id bigint := private.current_profile_id();
begin
  if auth.uid() is null or caller_profile_id is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;
  if p_hidden is null then
    raise exception 'message preview setting must not be null' using errcode = '22023';
  end if;
  insert into public.notification_preferences as preference (profile_id, message_preview_hidden)
  values (caller_profile_id, p_hidden)
  on conflict (profile_id) do update set
    message_preview_hidden = excluded.message_preview_hidden,
    updated_at = now();
end;
$$;
alter function public.set_my_message_preview_hidden(boolean) owner to postgres;

-- `p_level`이 null이면 멤버가 고른 값을 지워 그룹의 알림 기본값을 따르게 한다(§7.16).
create or replace function public.set_my_group_notification_level(
  p_group_id uuid,
  p_level public.group_notification_level
) returns void
language plpgsql security definer
set search_path = ''
as $$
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
$$;
alter function public.set_my_group_notification_level(uuid, public.group_notification_level) owner to postgres;

create or replace function public.register_my_web_push_subscription(
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_expiration_time double precision default null
) returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  caller_profile_id bigint := private.current_profile_id();
  live boolean;
begin
  if auth.uid() is null or caller_profile_id is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;
  if p_endpoint !~ '^https://[^[:space:]]+$'
    or p_p256dh !~ '^[A-Za-z0-9_-]+$'
    or p_auth !~ '^[A-Za-z0-9_-]+$'
    or p_expiration_time < 0
    or p_expiration_time > 253402300799999 then
    raise exception 'invalid web push subscription' using errcode = '22023';
  end if;
  -- 같은 키로 다시 올라온 gone endpoint는 브라우저가 들고 있던 죽은 구독이라 살리지 않는다.
  -- 그래야 클라이언트가 `gone`을 보고 새로 구독한다. 새 구독은 키가 반드시 바뀌므로, endpoint가
  -- 우연히 같아도 키가 다르면 살린다.
  insert into private.web_push_subscriptions as subscription (
    profile_id, endpoint, p256dh, auth, expiration_time
  ) values (
    caller_profile_id, p_endpoint, p_p256dh, p_auth,
    case when p_expiration_time is null
      then null
      else to_timestamp(p_expiration_time / 1000.0)
    end
  ) on conflict (endpoint) do update set
    profile_id = excluded.profile_id,
    p256dh = excluded.p256dh,
    auth = excluded.auth,
    expiration_time = excluded.expiration_time,
    gone_at = case
      when subscription.p256dh = excluded.p256dh
        and subscription.auth = excluded.auth
        then subscription.gone_at
    end,
    updated_at = now()
  returning subscription.gone_at is null into live;
  -- false면 클라이언트는 새로 구독해 다시 올린다. 상태를 따로 읽다 실패하거나, 다른 계정이 쓰던
  -- gone endpoint를 넘겨받은 경우에도 이 답 하나로 걸러진다.
  return live;
end;
$$;
alter function public.register_my_web_push_subscription(text, text, text, double precision) owner to postgres;

create or replace function public.unregister_my_web_push_subscription(p_endpoint text)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or private.current_profile_id() is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;
  delete from private.web_push_subscriptions
  where endpoint = p_endpoint and profile_id = private.current_profile_id();
  return found;
end;
$$;
alter function public.unregister_my_web_push_subscription(text) owner to postgres;

create or replace function public.get_my_web_push_status(p_endpoint text)
returns table (subscribed boolean, gone boolean)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or private.current_profile_id() is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;
  return query
  select coalesce(bool_or(subscription.gone_at is null), false),
    coalesce(bool_or(subscription.gone_at is not null), false)
  from private.web_push_subscriptions as subscription
  where subscription.endpoint = p_endpoint
    and subscription.profile_id = private.current_profile_id();
end;
$$;
alter function public.get_my_web_push_status(text) owner to postgres;

create or replace function public.resolve_my_notification_destination(p_notification_id uuid)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  target public.notifications;
  destination text := '/noti';
  group_slug text;
  profile_pub_id text;
begin
  if auth.uid() is null or private.current_profile_id() is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;
  select notification.* into target
  from public.notifications as notification
  where notification.id = p_notification_id
    and notification.recipient_profile_id = private.current_profile_id()
  for update;
  if target.id is null then
    raise exception 'notification not found' using errcode = 'P0002';
  end if;

  if target.post_id is not null and private.can_read_post(target.post_id) then
    if target.group_id is not null then
      select group_record.slug into group_slug
      from public.groups as group_record
      where group_record.id = target.group_id;
      if group_slug is not null then
        destination := '/groups/' || group_slug || '/posts/' || target.post_id::text;
      end if;
    else
      select profile.pub_id into profile_pub_id
      from public.posts as post
      join public.profiles as profile on profile.id = post.timeline_profile_id
      where post.id = target.post_id;
      if profile_pub_id is not null then
        destination := '/profile/' || profile_pub_id || '/posts/' || target.post_id::text;
      end if;
    end if;
  elsif target.group_id is not null and private.is_group_member(target.group_id) then
    select group_record.slug into group_slug
    from public.groups as group_record
    where group_record.id = target.group_id;
    if group_slug is not null then destination := '/groups/' || group_slug; end if;
  elsif target.target_profile_id is not null then
    select profile.pub_id into profile_pub_id
    from public.profiles as profile
    where profile.id = target.target_profile_id
      and profile.status = 'accepted' and profile.deleted_at is null;
    if profile_pub_id is not null then destination := '/profile/' || profile_pub_id; end if;
  elsif target.kind = 'gongang_preempted' then
    destination := '/menu/gongang';
  elsif target.kind = 'poked' then
    destination := '/pokes';
  end if;

  update public.notifications set read_at = coalesce(read_at, now()) where id = target.id;
  return destination;
end;
$$;
alter function public.resolve_my_notification_destination(uuid) owner to postgres;

-- 알림 Push 카드의 제목과 본문(기능 명세 §14.13). 알림함의 `title`은 이름·그룹 줄 아래에 놓이는 문장이라
-- 카드에 그대로 쓰면 누가·어디서가 빠진다. 제목에 행위자나 그룹을, 본문에 일어난 일을 둔다. 이름과
-- 제목은 발송 시점 값이다. 댓글 내용, 반려·제한 사유는 잠금 화면에 싣지 않는다.
create or replace function private.notification_push_content(p_notification_id uuid)
returns table (title text, body text)
language sql
stable
set search_path = ''
as $$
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
$$;
alter function private.notification_push_content(uuid) owner to postgres;

create or replace function public.claim_notification_deliveries(
  p_limit integer default 50,
  p_lease_seconds integer default 120
) returns table (
  delivery_id uuid,
  lease_id uuid,
  channel private.notification_delivery_channel,
  endpoint text,
  p256dh text,
  auth text,
  recipient_email text,
  notification_id uuid,
  -- 메시지 Push면 채운다. 이때 `notification_id`, `importance`, `category`는 비어 있다.
  message_id uuid,
  conversation_id uuid,
  importance public.notification_importance,
  category public.notification_category,
  grouping_key uuid,
  title text,
  body text,
  tag text,
  -- `deleted`면 이미 띄운 메시지 카드를 고쳐 쓰는 Push다(§11.5). 제목·본문은 대신 보일 메시지다.
  message_event text
)
language plpgsql security definer
set search_path = ''
as $$
begin
  if p_limit not between 1 and 200 or p_lease_seconds not between 30 and 600 then
    raise exception 'invalid notification lease parameters' using errcode = '22023';
  end if;
  update private.notification_delivery_outbox as delivery
  set status = 'suppressed', completed_at = now(),
    lease_id = null, lease_expires_at = null,
    last_error_code = 'no_longer_deliverable'
  where delivery.channel = 'web_push'
    and (
      delivery.status = 'pending'
      or (delivery.status = 'leased' and delivery.lease_expires_at <= now())
    )
    and delivery.available_at <= now()
    and not private.notification_delivery_allowed(delivery);
  update private.notification_delivery_outbox as delivery
  set status = 'dead', completed_at = now(),
    lease_id = null, lease_expires_at = null,
    last_error_code = 'attempts_exhausted'
  where (
      delivery.status = 'pending'
      or (delivery.status = 'leased' and delivery.lease_expires_at <= now())
    )
    and delivery.available_at <= now()
    and delivery.attempt_count >= 10;

  return query
  with candidates as (
    select delivery.id
    from private.notification_delivery_outbox as delivery
    where (
        delivery.status = 'pending'
        or (delivery.status = 'leased' and delivery.lease_expires_at <= now())
      )
      and delivery.available_at <= now()
      and delivery.attempt_count < 10
    order by delivery.available_at, delivery.created_at, delivery.id
    for update skip locked
    limit p_limit
  ), claimed as (
    update private.notification_delivery_outbox as delivery
    set status = 'leased', lease_id = gen_random_uuid(),
      lease_expires_at = now() + make_interval(secs => p_lease_seconds),
      attempt_count = delivery.attempt_count + 1
    from candidates
    where delivery.id = candidates.id
    returning delivery.*
  ), keys as (
    -- 메시지 본문은 이 배치에 메시지 Push가 있을 때만 키를 읽어 복호화한다.
    select case
      when exists (select 1 from claimed where claimed.message_id is not null
        and claimed.message_event is distinct from 'reaction')
        then private.message_keys()
    end as value
  )
  select claimed.id, claimed.lease_id, claimed.channel,
    subscription.endpoint, subscription.p256dh, subscription.auth,
    claimed.recipient_email, notification.id,
    claimed.message_id, message_content.conversation_id,
    notification.importance, notification.category,
    subscription.id,
    coalesce(
      message_content.title, suspension_content.title, push_content.title, notification.title
    ),
    case
      when claimed.message_id is not null then message_content.body
      when claimed.suspension_id is not null then suspension_content.body
      when claimed.channel = 'web_push' then push_content.body
      -- 메일은 계정 상태 알림에만 쓴다. 제목은 알림함 문장 그대로다.
      else case notification.kind
      when 'account_approved' then '가입이 승인되었습니다.'
      when 'account_rejected' then case
        when rejection_content.reason is not null
          then '사유: ' || rejection_content.reason || chr(10) || chr(10)
        else ''
      end || '학교 프로필 설정에서 정보를 고쳐 다시 제출해 주세요.'
      when 'account_blocked' then '가입이 차단되었습니다.'
      when 'account_unblocked' then '학교 프로필 설정에서 정보를 확인하고 다시 제출해 주세요.'
      else '새 알림이 있습니다.'
      end
    end,
    case
      when claimed.message_id is not null
        then 'message:' || message_content.conversation_id::text
      when claimed.suspension_id is not null
        then 'suspension:' || claimed.suspension_id::text || ':' || claimed.suspension_event
      when notification.importance = 'high'
        then 'notification:' || notification.id::text
      else 'notification-category:' || notification.category::text || ':' || subscription.id::text
    end,
    claimed.message_event
  from claimed
  left join private.web_push_subscriptions as subscription
    on subscription.id = claimed.subscription_id
  left join public.notifications as notification
    on notification.id = claimed.notification_id
  cross join keys
  -- 삭제 Push는 카드를 아직 안 읽은 그 대화의 가장 최근 메시지로 고쳐 쓴다. 없으면 지운 메시지 자체를
  -- 넘겨 `삭제된 메시지입니다.`로 덮는다. 새 메시지 Push와 같은 수신 설정(끄기·멘션만)을 따른다.
  left join lateral (
    select candidate.id
    from private.messages as deleted
    join public.conversation_members as member
      on member.conversation_id = deleted.conversation_id
      and member.profile_id = claimed.recipient_profile_id
    join private.messages as candidate
      on candidate.conversation_id = deleted.conversation_id
    where claimed.message_event = 'deleted'
      and deleted.id = claimed.message_id
      and candidate.deleted_at is null
      and candidate.system_kind is null
      and candidate.sender_id is distinct from claimed.recipient_profile_id
      and candidate.sent_at >= member.joined_at
      and (member.last_read_sent_at, member.last_read_message_id) < (candidate.sent_at, candidate.id)
      and private.member_wants_message_push(member, candidate)
    order by candidate.sent_at desc, candidate.id desc
    limit 1
  ) as replacement on true
  left join lateral (
    select * from private.message_reaction_push_content(
      claimed.message_id, claimed.reaction_profile_id
    )
    where claimed.message_event = 'reaction'
    union all
    select * from private.message_push_content(
      coalesce(replacement.id, claimed.message_id), claimed.recipient_profile_id, keys.value
    )
    where claimed.message_event is distinct from 'reaction'
  ) as message_content on true
  left join lateral private.notification_push_content(notification.id) as push_content
    on claimed.channel = 'web_push'
  left join lateral (
    select
      case claimed.suspension_event
        when 'suspended' then '이용이 정지되었습니다.'
        else '이용 정지가 해제되었습니다.'
      end as title,
      case claimed.suspension_event
        when 'suspended' then
          '사유: ' || suspension.reason || chr(10) || '해제 예정: ' || coalesce(
            to_char(suspension.expires_at at time zone 'Asia/Seoul', 'YYYY"년" FMMM"월" FMDD"일" HH24:MI') || ' (한국 시간)',
            '무기한'
          )
        else '다시 KMLA Online을 이용할 수 있습니다.'
      end as body
    from private.profile_suspensions as suspension
    where suspension.id = claimed.suspension_id
  ) as suspension_content on true
  -- 반려 기록은 알림과 같은 트랜잭션에서 남으므로 알림 시각 이전의 가장 최근 기록이 그 반려다.
  -- 발송 전에 승인돼 기록이 지워졌으면 사유 없이 보낸다.
  left join lateral (
    select record.reason
    from private.application_rejections as record
    where notification.kind = 'account_rejected'
      and record.profile_id = notification.recipient_profile_id
      and record.rejected_at <= notification.created_at
    order by record.rejected_at desc, record.id desc
    limit 1
  ) as rejection_content on true;
end;
$$;
alter function public.claim_notification_deliveries(integer, integer) owner to postgres;

create or replace function public.prepare_notification_delivery(
  p_delivery_id uuid,
  p_lease_id uuid
) returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  target private.notification_delivery_outbox;
begin
  select delivery.* into target
  from private.notification_delivery_outbox as delivery
  where delivery.id = p_delivery_id
    and delivery.status = 'leased'
    and delivery.lease_id = p_lease_id
    and delivery.lease_expires_at > now()
  for update;

  if target.id is null then return false; end if;
  if private.notification_delivery_allowed(target) then return true; end if;

  update private.notification_delivery_outbox
  set status = 'suppressed', completed_at = now(),
    lease_id = null, lease_expires_at = null,
    last_error_code = 'no_longer_deliverable'
  where id = target.id;

  insert into private.notification_delivery_attempts (
    delivery_id, outcome, error_code
  ) values (target.id, 'suppressed', 'no_longer_deliverable');

  return false;
end;
$$;
alter function public.prepare_notification_delivery(uuid, uuid) owner to postgres;

create or replace function public.complete_notification_delivery(
  p_delivery_id uuid,
  p_lease_id uuid,
  p_outcome text,
  p_status_code integer default null,
  p_error_code text default null
) returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  target private.notification_delivery_outbox;
begin
  if p_outcome not in ('sent', 'suppressed', 'retry', 'dead', 'gone') then
    raise exception 'invalid notification delivery outcome' using errcode = '22023';
  end if;
  select delivery.* into target
  from private.notification_delivery_outbox as delivery
  where delivery.id = p_delivery_id and delivery.status = 'leased'
    and delivery.lease_id = p_lease_id
  for update;
  if target.id is null then return false; end if;

  insert into private.notification_delivery_attempts (
    delivery_id, outcome, status_code, error_code
  ) values (target.id, p_outcome, p_status_code, left(p_error_code, 80));

  -- 이 delivery가 쌓인 뒤 구독이 새 키로 다시 등록됐다면 404/410은 옛 키에 대한 답이다.
  -- 그대로 표시하면 방금 살아난 구독을 다시 죽인다.
  if p_outcome = 'gone' then
    update private.web_push_subscriptions
    set gone_at = coalesce(gone_at, now())
    where id = target.subscription_id
      and updated_at <= target.created_at;
  end if;

  if p_outcome = 'retry' and target.attempt_count < 5 then
    update private.notification_delivery_outbox
    set status = 'pending', lease_id = null, lease_expires_at = null,
      available_at = now() + make_interval(secs => least(3600, 15 * (2 ^ target.attempt_count)::integer)),
      last_status_code = p_status_code, last_error_code = left(p_error_code, 80)
    where id = target.id;
  else
    update private.notification_delivery_outbox
    set status = case
        when p_outcome = 'sent' then 'sent'::private.notification_delivery_status
        when p_outcome = 'suppressed' then 'suppressed'::private.notification_delivery_status
        else 'dead'::private.notification_delivery_status
      end,
      lease_id = null, lease_expires_at = null, completed_at = now(),
      last_status_code = p_status_code, last_error_code = left(p_error_code, 80)
    where id = target.id;
  end if;
  return true;
end;
$$;
alter function public.complete_notification_delivery(uuid, uuid, text, integer, text) owner to postgres;

create or replace function private.cleanup_expired_notifications()
returns bigint
language plpgsql security definer
set search_path = ''
as $$
declare
  removed bigint;
begin
  delete from public.notifications
  where last_activity_at < now() - interval '30 days';
  get diagnostics removed = row_count;
  delete from private.notification_event_keys
  where notification_id is null and created_at < now() - interval '30 days';
  delete from private.web_push_subscriptions
  where gone_at < now() - interval '30 days';
  -- 메시지 Push 행은 알림처럼 cascade로 지워지지 않는다. 메시지는 삭제해도 행이 남기 때문이다.
  -- 이용 정지 메일 행도 알림 행이 없어 cascade로 지워지지 않는다. 받는 주소를 오래 남기지 않는다.
  -- 답글 집계 알림은 새 답글마다 보존 기간이 늘어나므로, 그 행의 끝난 Push도 알림을 기다리지 않고 지운다.
  delete from private.notification_delivery_outbox
  where completed_at < now() - interval '30 days';
  return removed;
end;
$$;
alter function private.cleanup_expired_notifications() owner to postgres;

create or replace function private.invoke_notification_dispatcher()
returns bigint
language plpgsql security definer
set search_path = ''
as $$
declare
  project_url text;
  dispatcher_secret text;
  request_id bigint;
begin
  select decrypted_secret into project_url
  from vault.decrypted_secrets where name = 'project_url';
  select decrypted_secret into dispatcher_secret
  from vault.decrypted_secrets where name = 'notification_dispatch_secret';
  if project_url is null or dispatcher_secret is null then return null; end if;
  select net.http_post(
    url := project_url || '/functions/v1/dispatch-notifications',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-dispatch-secret', dispatcher_secret
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000
  ) into request_id;
  return request_id;
end;
$$;
alter function private.invoke_notification_dispatcher() owner to postgres;

-- 30초 Cron의 진입점. 가져갈 delivery가 없으면 Edge Function을 부르지 않는다. 큐가 빈 시간이
-- 대부분이라 무조건 부르면 하루 2,880번 빈 호출이 나간다. 조건은 claim_notification_deliveries가
-- 가져가는 행에, 5초 안에 발송 시각이 되는 행을 더한다. dispatcher는 그만큼 기다렸다 메시지를 가져가므로
-- (next_message_delivery_at), 전송 때 바로 깨우는 요청이 실패해도 예전처럼 이 Cron이 받아 준다.
create or replace function private.invoke_notification_dispatcher_if_due()
returns bigint
language plpgsql security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1
    from private.notification_delivery_outbox as delivery
    where (
        delivery.status = 'pending'
        or (delivery.status = 'leased' and delivery.lease_expires_at <= now())
      )
      and delivery.available_at <= now() + interval '5 seconds'
  ) then
    return null;
  end if;
  return private.invoke_notification_dispatcher();
end;
$$;
alter function private.invoke_notification_dispatcher_if_due() owner to postgres;

-- dispatcher를 곧바로 깨운 마지막 시각. 한 행만 둔다.
create table private.notification_dispatcher_wakes (
  id smallint primary key default 1,
  woken_at timestamptz not null,
  constraint notification_dispatcher_wakes_singleton check (id = 1)
);
alter table private.notification_dispatcher_wakes owner to postgres;

-- 30초 Cron을 기다리지 않고 dispatcher를 깨운다(알림 기술 설계 §11.2). 1초 안에 이미 깨웠으면 다시
-- 부르지 않는다. 깨어난 dispatcher가 곧 발송 시각이 되는 메시지를 기다렸다 가져가므로 그 사이의
-- 메시지도 놓치지 않는다. pg_net 요청은 commit 뒤에 나가므로 아직 보이지 않는 행을 찾지 않는다.
create or replace function private.wake_notification_dispatcher()
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  -- 이 함수는 전송 트랜잭션 안에서 돈다. 모든 전송이 한 행의 잠금에 줄을 서지 않도록, 먼저 잠그지
  -- 않고 읽어 최근에 깨웠으면 넘어가고, 다른 트랜잭션이 지금 깨우는 중이면 기다리지 않고 넘어간다.
  if exists (
    select 1
    from private.notification_dispatcher_wakes as wake
    where wake.woken_at >= now() - interval '1 second'
  ) then
    return;
  end if;
  if not pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtext('private.wake_notification_dispatcher')
  ) then
    return;
  end if;

  insert into private.notification_dispatcher_wakes as wake (id, woken_at)
  values (1, now())
  on conflict (id) do update set woken_at = excluded.woken_at
  where wake.woken_at < now() - interval '1 second';
  if found then
    perform private.invoke_notification_dispatcher();
  end if;
end;
$$;
alter function private.wake_notification_dispatcher() owner to postgres;

-- 곧(`p_within_seconds` 안에) 발송 시각이 되는 대기 중 메시지 Push의 가장 이른 시각. dispatcher가
-- 이 시각까지 기다렸다 다시 가져간다. 없으면 `null`이다.
create or replace function public.next_message_delivery_at(p_within_seconds integer default 5)
returns timestamptz
language sql stable security definer
set search_path = ''
as $$
  select min(delivery.available_at)
  from private.notification_delivery_outbox as delivery
  where delivery.message_id is not null
    and delivery.status = 'pending'
    and delivery.available_at <= now() + make_interval(secs => least(greatest(p_within_seconds, 0), 10));
$$;
alter function public.next_message_delivery_at(integer) owner to postgres;

-- 댓글·답글 알림에 싣는 작성자 표시명(기능 명세 §14.8). 익명 댓글은 실제 신원 대신 `익명`이다.
create or replace function private.comment_actor_display_name(
  p_identity public.notification_actor_identity,
  p_profile_name text
) returns text
language sql immutable
set search_path = ''
as $$
  select case p_identity
    when 'identified' then coalesce(p_profile_name, '탈퇴한 사용자')
    when 'anonymous' then '익명'
    else '운영진'
  end;
$$;
alter function private.comment_actor_display_name(public.notification_actor_identity, text) owner to postgres;

-- 한 댓글에 달린 답글 알림을 한 행으로 모으는 aggregate key(기능 명세 §14.9).
create or replace function private.comment_reply_aggregate_key(p_parent_comment_id uuid)
returns text
language sql immutable
set search_path = ''
as $$
  select 'comment-replies:' || p_parent_comment_id::text;
$$;
alter function private.comment_reply_aggregate_key(uuid) owner to postgres;

-- 답글 집계 알림을 지금 남아 있는 답글에 맞춘다(기능 명세 §14.9). 이 알림으로 모인 답글(event key가
-- 이 알림을 가리키는 답글) 가운데 가장 최근 것의 작성자와 본문을 보여 주고, 인원은 서로 다른 작성자로
-- 센다. 같은 사람의 실명 답글과 익명 답글은 다른 사람으로 세야 익명 답글의 주인이 드러나지 않는다.
-- 운영진 명의는 누가 썼든 `운영진` 하나다. 남은 답글이 없으면 알림을 지운다.
--
-- 새 답글은 `p_added_reply_id`와 그 작성자로 넘긴다. 댓글 insert 트리거에서 부르므로 create_post_comment가
-- 아직 작성자 행을 넣기 전이고, 이 답글이 방금 알림을 올린 활동이므로 created_at과 관계없이 가장 최근
-- 답글이다(created_at은 트랜잭션 시작 시각이라 먼저 시작해 늦게 끝난 답글이 더 이를 수 있다).
--
-- 지울 답글은 `p_removed_comment_id`로 넘긴다. 삭제가 반영되기 전에 불러도 그 답글을 빼고, 보이던 답글이면
-- 마지막 활동 시각을 남은 답글로 되돌리며, 아직 나가지 않은 그 답글의 Push를 거둔다. 예전에 답글마다 알림 행이
-- 있을 때는 행 삭제가 이 일을 했다. 읽음 상태는 되돌리지 않는다 -- 지운 답글 전에 읽었는지 알 수 없다.
create or replace function private.sync_comment_reply_notification(
  p_parent_comment_id uuid,
  p_added_reply_id uuid default null,
  p_added_author_profile_id bigint default null,
  p_removed_comment_id uuid default null
) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  aggregate_key text := private.comment_reply_aggregate_key(p_parent_comment_id);
  target_notification_id uuid;
  shown_comment_id uuid;
  latest_comment_id uuid;
  latest_created_at timestamptz;
  latest_identity public.notification_actor_identity;
  latest_profile_id bigint;
  latest_profile_name text;
  latest_avatar_path text;
  replier_count integer;
begin
  if (p_added_reply_id is null) <> (p_added_author_profile_id is null) then
    raise exception 'an added reply needs its author' using errcode = '22023';
  end if;

  -- 새 답글을 모으는 emit_notification과 같은 잠금이다. 동시에 들어온 답글과 삭제가 서로의 결과를
  -- 덮어쓰지 않는다.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(aggregate_key, 0));

  select notification.id, notification.comment_id
  into target_notification_id, shown_comment_id
  from private.notification_event_keys as event
  join public.notifications as notification on notification.id = event.notification_id
  where event.event_key = aggregate_key;
  if target_notification_id is null then return; end if;

  with replies as (
    select reply.id, reply.created_at, reply_author.profile_id,
      reply.author_identity::text::public.notification_actor_identity as identity,
      case reply.author_identity
        when 'staff' then 'staff'
        else reply.author_identity::text || ':' || reply_author.profile_id::text
      end as replier_key
    from public.post_comments as reply
    left join private.comment_authors as author on author.comment_id = reply.id
    cross join lateral (
      select case
        when reply.id = p_added_reply_id then p_added_author_profile_id
        else author.profile_id
      end as profile_id
    ) as reply_author
    join private.notification_event_keys as event
      on event.event_key = 'comment:' || reply.id::text
    where reply.parent_comment_id = p_parent_comment_id
      and reply.deleted_at is null
      and reply.id is distinct from p_removed_comment_id
      and event.notification_id = target_notification_id
      -- 작성자를 알 수 없는 답글은 누구의 것으로도 세지 않는다.
      and reply_author.profile_id is not null
  ), latest as (
    select replies.id, replies.created_at, replies.identity, replies.profile_id
    from replies
    -- 새 답글, 아니면 지금 보이는 답글을 그대로 둔다. 보이던 답글이 지워질 때만 created_at으로 고른다.
    order by replies.id is not distinct from coalesce(p_added_reply_id, shown_comment_id) desc,
      replies.created_at desc, replies.id desc
    limit 1
  )
  select latest.id, latest.created_at, latest.identity, latest.profile_id,
    profile.name, profile.avatar_path,
    (select count(distinct replies.replier_key)::integer from replies)
  into latest_comment_id, latest_created_at, latest_identity, latest_profile_id,
    latest_profile_name, latest_avatar_path, replier_count
  from latest
  left join public.profiles as profile on profile.id = latest.profile_id;

  if p_removed_comment_id is not null then
    delete from private.notification_delivery_outbox as delivery
    where delivery.notification_id = target_notification_id
      and delivery.notification_event_key = 'comment:' || p_removed_comment_id::text
      -- 이미 lease를 잡고 보내는 중인 행은 막을 수 없고, 남겨야 결과 기록이 맞는다.
      and (
        delivery.status = 'pending'
        or (delivery.status = 'leased' and delivery.lease_expires_at <= now())
      );
  end if;

  if latest_comment_id is null then
    delete from public.notifications where id = target_notification_id;
    return;
  end if;

  update public.notifications as notification
  set comment_id = latest_comment_id,
    actor_identity = latest_identity,
    actor_profile_id = case when latest_identity = 'identified' then latest_profile_id end,
    actor_display_name = private.comment_actor_display_name(latest_identity, latest_profile_name),
    actor_avatar_path = case when latest_identity = 'identified' then latest_avatar_path end,
    actor_count = replier_count,
    last_activity_at = case
      when p_removed_comment_id is distinct from shown_comment_id then notification.last_activity_at
      else greatest(notification.created_at, least(notification.last_activity_at, latest_created_at))
    end
  where notification.id = target_notification_id;
end;
$$;
alter function private.sync_comment_reply_notification(uuid, uuid, bigint, uuid) owner to postgres;

create or replace function private.notify_comment_created()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  actor_profile_id bigint := private.current_profile_id();
  recipient_profile_id bigint;
  target_post public.posts;
  actor_profile public.profiles;
  actor_identity public.notification_actor_identity := new.author_identity::text::public.notification_actor_identity;
  notification_title text;
  -- 답글만 부모 댓글 단위로 모은다. 게시물에 바로 단 댓글은 하나씩 알린다(기능 명세 §14.9).
  reply_aggregate_key text;
  emitted_notification_id uuid;
begin
  if actor_profile_id is null then return new; end if;
  select post.* into target_post from public.posts as post where post.id = new.post_id;
  if target_post.id is null
    or (target_post.kind = 'profile' and target_post.visibility = 'private') then
    return new;
  end if;

  if new.parent_comment_id is not null then
    select author.profile_id into recipient_profile_id
    from private.comment_authors as author
    where author.comment_id = new.parent_comment_id;
    notification_title := '내 댓글에 새 답글이 등록되었습니다.';
    reply_aggregate_key := private.comment_reply_aggregate_key(new.parent_comment_id);
  else
    select author.profile_id into recipient_profile_id
    from private.post_authors as author
    where author.post_id = new.post_id;
    notification_title := '내 게시물에 새 댓글이 등록되었습니다.';
  end if;

  select profile.* into actor_profile
  from public.profiles as profile where profile.id = actor_profile_id;
  emitted_notification_id := private.emit_notification(
    'comment:' || new.id::text,
    recipient_profile_id,
    (case when new.parent_comment_id is null then 'post_commented' else 'comment_replied' end)::public.notification_kind,
    'normal', 'content', actor_identity, actor_profile_id,
    private.comment_actor_display_name(actor_identity, actor_profile.name),
    case when actor_identity = 'identified' then actor_profile.avatar_path end,
    notification_title, target_post.group_id, new.post_id, new.id,
    target_post.timeline_profile_id,
    p_aggregate_key => reply_aggregate_key
  );
  -- emit_notification은 행위자 수를 활동마다 하나씩 늘리고 댓글 참조를 처음 답글에 둔다. 답글 집계는
  -- 서로 다른 작성자 수와 가장 최근 답글을 보여야 하므로 여기서 다시 맞춘다.
  if reply_aggregate_key is not null and emitted_notification_id is not null then
    perform private.sync_comment_reply_notification(
      new.parent_comment_id,
      p_added_reply_id => new.id,
      p_added_author_profile_id => actor_profile_id
    );
  end if;
  return new;
end;
$$;
alter function private.notify_comment_created() owner to postgres;

-- 알림 제목은 그대로 잠금 화면 Push 제목이 된다. 게시물 제목을 밝히되(운영 조치 알림이 쓰는
-- 같은 문형) 40자에서 자른다 -- 길면 화면에서 잘려 문장이 통째로 사라진다.
create or replace function private.mention_notification_title(
  p_post_title text,
  p_in_comment boolean
) returns text
language sql immutable
set search_path = ''
as $$
  select '“'
    || case
      when char_length(btrim(coalesce(p_post_title, ''))) > 40
        then left(btrim(p_post_title), 39) || '…'
      else btrim(coalesce(p_post_title, ''))
    end
    || '” 게시물'
    || case when p_in_comment then '의 댓글' else '' end
    || '에서 회원님을 멘션했습니다.';
$$;
alter function private.mention_notification_title(text, boolean) owner to postgres;

-- 게시된 게시물의 현재 멘션 전원에게 알림을 시도한다. event key가 이미 알린 사람을 막으므로
-- 여러 번 불러도 처음 등장한 사람만 새 알림을 받는다.
create or replace function private.emit_post_mention_notifications(p_post_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  post_record public.posts;
  actor_profile_id bigint := private.current_profile_id();
  actor_profile public.profiles;
  actor_identity public.notification_actor_identity;
  mention record;
begin
  if actor_profile_id is null then return; end if;
  select post.* into post_record from public.posts as post where post.id = p_post_id;
  if post_record.id is null or post_record.published_at is null
    or post_record.kind <> 'group' then
    return;
  end if;
  actor_identity := post_record.author_identity::text::public.notification_actor_identity;
  select profile.* into actor_profile
  from public.profiles as profile where profile.id = actor_profile_id;

  for mention in
    select target.profile_id from public.post_mentions as target
    where target.post_id = p_post_id
  loop
    perform private.emit_notification(
      'post-mention:' || p_post_id::text || ':' || mention.profile_id::text,
      mention.profile_id, 'post_mentioned', 'normal', 'content', actor_identity,
      actor_profile_id,
      case actor_identity
        when 'identified' then coalesce(actor_profile.name, '탈퇴한 사용자')
        else '운영진'
      end,
      case when actor_identity = 'identified' then actor_profile.avatar_path end,
      private.mention_notification_title(post_record.title, false),
      post_record.group_id, p_post_id
    );
  end loop;
end;
$$;
alter function private.emit_post_mention_notifications(uuid) owner to postgres;

create or replace function private.notify_post_mention()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform private.emit_post_mention_notifications(new.post_id);
  return new;
end;
$$;
alter function private.notify_post_mention() owner to postgres;

create or replace function private.notify_comment_mention()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  comment_record public.post_comments;
  post_record public.posts;
  actor_profile_id bigint := private.current_profile_id();
  actor_profile public.profiles;
  actor_identity public.notification_actor_identity;
  direct_recipient_profile_id bigint;
begin
  if actor_profile_id is null then return new; end if;
  select comment.* into comment_record
  from public.post_comments as comment where comment.id = new.comment_id;
  if comment_record.id is null or comment_record.deleted_at is not null then
    return new;
  end if;
  select post.* into post_record
  from public.posts as post where post.id = comment_record.post_id;
  if post_record.id is null or post_record.published_at is null then return new; end if;

  -- 댓글·답글 알림이 이미 간 사람에게는 멘션 알림을 만들지 않는다(기능 명세 §14.9). 한 댓글로
  -- 알림 카드 두 장을 받는 일이 없어야 한다.
  if comment_record.parent_comment_id is not null then
    select author.profile_id into direct_recipient_profile_id
    from private.comment_authors as author
    where author.comment_id = comment_record.parent_comment_id;
  else
    select author.profile_id into direct_recipient_profile_id
    from private.post_authors as author
    where author.post_id = comment_record.post_id;
  end if;
  if new.profile_id is not distinct from direct_recipient_profile_id then
    return new;
  end if;

  actor_identity := comment_record.author_identity::text::public.notification_actor_identity;
  select profile.* into actor_profile
  from public.profiles as profile where profile.id = actor_profile_id;
  perform private.emit_notification(
    'comment-mention:' || new.comment_id::text || ':' || new.profile_id::text,
    new.profile_id, 'comment_mentioned', 'normal', 'content', actor_identity,
    actor_profile_id,
    case actor_identity
      when 'identified' then coalesce(actor_profile.name, '탈퇴한 사용자')
      else '운영진'
    end,
    case when actor_identity = 'identified' then actor_profile.avatar_path end,
    private.mention_notification_title(post_record.title, true),
    post_record.group_id, comment_record.post_id, new.comment_id
  );
  return new;
end;
$$;
alter function private.notify_comment_mention() owner to postgres;

create or replace function private.notify_reaction_created()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  recipient_profile_id bigint;
  target_post public.posts;
  actor_profile public.profiles;
  target_comment_id uuid;
  target_post_id uuid;
  notification_kind public.notification_kind;
  aggregate_key text;
begin
  if auth.uid() is null then return new; end if;
  if tg_table_name = 'post_reactions' then
    target_post_id := new.post_id;
    notification_kind := 'post_reacted';
    aggregate_key := 'post-reactions:' || new.post_id::text;
    select author.profile_id into recipient_profile_id
    from private.post_authors as author where author.post_id = new.post_id;
  else
    target_comment_id := new.comment_id;
    notification_kind := 'comment_reacted';
    aggregate_key := 'comment-reactions:' || new.comment_id::text;
    select comment.post_id, author.profile_id
    into target_post_id, recipient_profile_id
    from public.post_comments as comment
    join private.comment_authors as author on author.comment_id = comment.id
    where comment.id = new.comment_id and comment.deleted_at is null;
  end if;

  select post.* into target_post from public.posts as post where post.id = target_post_id;
  if target_post.id is null
    or (target_post.kind = 'profile' and target_post.visibility = 'private') then
    return new;
  end if;
  select profile.* into actor_profile
  from public.profiles as profile where profile.id = new.profile_id;
  perform private.emit_notification(
    aggregate_key || ':actor:' || new.profile_id::text,
    recipient_profile_id, notification_kind, 'low', 'content', 'identified',
    new.profile_id, coalesce(actor_profile.name, '탈퇴한 사용자'), actor_profile.avatar_path,
    '새 반응이 등록되었습니다.', target_post.group_id, target_post_id,
    target_comment_id, target_post.timeline_profile_id, null, aggregate_key
  );
  return new;
end;
$$;
alter function private.notify_reaction_created() owner to postgres;

create or replace function private.notify_post_published()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  actor_profile_id bigint := private.current_profile_id();
  actor_profile public.profiles;
  actor_identity public.notification_actor_identity := new.author_identity::text::public.notification_actor_identity;
  created_notification_ids uuid[];
begin
  if new.published_at is null or (tg_op = 'UPDATE' and old.published_at is not null)
    or (new.kind = 'profile' and new.visibility = 'private') then
    return new;
  end if;
  if actor_profile_id is null then return new; end if;
  select profile.* into actor_profile
  from public.profiles as profile where profile.id = actor_profile_id;

  if new.kind = 'group' then
    -- `emit_notification()`을 멤버 수만큼 부르면 멤버가 많은 그룹의 게시가 그만큼 느려져 한 번에 넣는다.
    -- 규칙은 그 함수와 같다. event key가 이미 있으면 건너뛰고, 정지됐거나 탈퇴한 사람은 key만 남긴다.
    with recipients as materialized (
      select
        membership.profile_id,
        'group-post:' || new.id::text || ':recipient:' || membership.profile_id::text as event_key,
        gen_random_uuid() as notification_id,
        profile.deleted_at is null
          and not private.profile_suspended(membership.profile_id) as deliverable
      from public.group_memberships as membership
      join public.groups as group_record on group_record.id = membership.group_id
      join public.profiles as profile on profile.id = membership.profile_id
      where membership.group_id = new.group_id
        and membership.profile_id <> actor_profile_id
        and coalesce(membership.notification_level, group_record.default_notification_level) = 'all'
    ),
    claimed as (
      insert into private.notification_event_keys (event_key, notification_id)
      select recipients.event_key, case when recipients.deliverable then recipients.notification_id end
      from recipients
      on conflict do nothing
      returning event_key
    ),
    created as (
      insert into public.notifications (
        id, recipient_profile_id, kind, importance, category, actor_identity,
        actor_profile_id, actor_display_name, actor_avatar_path, group_id, post_id, title
      )
      select
        recipients.notification_id, recipients.profile_id, 'group_posted', 'low', 'group', actor_identity,
        case when actor_identity = 'identified' then actor_profile_id end,
        case actor_identity
          when 'identified' then coalesce(actor_profile.name, '탈퇴한 사용자')
          when 'anonymous' then '익명'
          else '운영진'
        end,
        case when actor_identity = 'identified' then actor_profile.avatar_path end,
        new.group_id, new.id, btrim(new.title)
      from recipients
      join claimed on claimed.event_key = recipients.event_key
      where recipients.deliverable
      returning id
    )
    select array_agg(created.id) into created_notification_ids from created;

    insert into private.notification_delivery_outbox (
      notification_id, recipient_profile_id, subscription_id, channel, notification_event_key
    )
    select
      notification.id, notification.recipient_profile_id, subscription.id, 'web_push',
      'group-post:' || new.id::text || ':recipient:' || notification.recipient_profile_id::text
    from public.notifications as notification
    join private.web_push_subscriptions as subscription
      on subscription.profile_id = notification.recipient_profile_id
      and subscription.gone_at is null
    where notification.id = any(created_notification_ids)
      and private.notification_push_allowed(
        notification, subscription.created_at, subscription.expiration_time
      )
    on conflict do nothing;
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
$$;
alter function private.notify_post_published() owner to postgres;

create or replace function private.notify_group_join_requested()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  actor_profile public.profiles;
  recipient record;
begin
  if private.current_profile_id() is null then return new; end if;
  select profile.* into actor_profile
  from public.profiles as profile where profile.id = new.profile_id;
  for recipient in
    select membership.profile_id
    from public.group_memberships as membership
    where membership.group_id = new.group_id and membership.role in ('owner', 'admin')
  loop
    perform private.emit_notification(
      'group-join-request:' || new.id::text || ':recipient:' || recipient.profile_id::text,
      recipient.profile_id, 'group_join_requested', 'normal', 'group', 'identified',
      new.profile_id, actor_profile.name, actor_profile.avatar_path,
      '새 그룹 가입 요청이 있습니다.', new.group_id
    );
  end loop;
  return new;
end;
$$;
alter function private.notify_group_join_requested() owner to postgres;

create or replace function private.notify_official_group_joined()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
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
$$;
alter function private.notify_official_group_joined() owner to postgres;

-- 가입 대상에서 벗어나 공식 그룹에서 빠졌음을 알린다(§7.1, §14.4). 한 번의 변경으로 여러 그룹에서
-- 빠지면 하나로 묶는다. 더는 열 수 없는 그룹이라 `group_id`를 남기지 않고 이름을 싣는다.
create or replace function private.notify_official_groups_left(
  p_profile_id bigint,
  p_group_names text[]
) returns void
language plpgsql security definer
set search_path = ''
as $$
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
$$;
alter function private.notify_official_groups_left(bigint, text[]) owner to postgres;

create or replace function private.notify_group_changed()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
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
$$;
alter function private.notify_group_changed() owner to postgres;

create or replace function private.notify_profile_changed()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  actor_profile_id bigint := private.current_profile_id();
  notification_id uuid;
  event_kind public.notification_kind;
  event_importance public.notification_importance;
  event_title text;
  recipient_email text;
begin
  if actor_profile_id is null then return new; end if;
  if old.status is distinct from new.status and new.status in ('accepted', 'blocked', 'draft') then
    -- `draft`로 돌아가는 길은 반려(승인 대기에서)와 차단 해제(차단에서) 두 가지다.
    event_kind := case
      when new.status = 'accepted' then 'account_approved'
      when new.status = 'blocked' then 'account_blocked'
      when old.status = 'pending' then 'account_rejected'
      else 'account_unblocked'
    end;
    event_importance := 'high';
    event_title := case event_kind
      when 'account_approved' then '가입이 승인되었습니다.'
      when 'account_blocked' then '가입이 차단되었습니다.'
      when 'account_rejected' then '가입 신청이 반려되었습니다.'
      else '차단이 해제되었습니다.'
    end;
    notification_id := private.emit_notification(
      'account-status:' || new.id::text || ':' || txid_current()::text,
      new.id, event_kind, event_importance, 'account', 'staff', actor_profile_id,
      '운영진', null, event_title, null, null, null, new.id
    );
    select user_record.email into recipient_email
    from auth.users as user_record where user_record.id = new.auth_user_id;
    perform private.enqueue_notification_email(notification_id, recipient_email);
  elsif old.role is distinct from new.role then
    perform private.emit_notification(
      'app-role:' || new.id::text || ':' || txid_current()::text,
      new.id,
      (case when new.role = 'admin' then 'app_admin_granted' else 'app_admin_revoked' end)::public.notification_kind,
      'high', 'account', 'staff', actor_profile_id, '운영진', null,
      case when new.role = 'admin'
        then '앱 관리자로 임명되었습니다.'
        else '앱 관리자 권한이 해제되었습니다.'
      end,
      null, null, null, new.id
    );
  end if;
  return new;
end;
$$;
alter function private.notify_profile_changed() owner to postgres;

-- 재학생이 졸업생으로 바뀌었음을 알린다. 3월 1일 일괄 전환에는 행위자가 없고 앱 관리자의 유형 수정에는
-- 있지만, 받는 사람에게는 같은 사건이므로 같은 알림 하나를 보낸다. 공식 그룹에서 빠진 알림은 이 알림이
-- 대신한다(`private.sync_profile_official_memberships`). 승인 전인 사람에게는 보내지 않는다.
create or replace function private.notify_profile_graduated()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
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
$$;
alter function private.notify_profile_graduated() owner to postgres;

create or replace function private.notify_profile_permission_changed()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  target_profile_id bigint := coalesce(new.profile_id, old.profile_id);
  actor_profile_id bigint := private.current_profile_id();
begin
  if actor_profile_id is null then return coalesce(new, old); end if;
  if coalesce(new.permission_key, old.permission_key) = 'gongang.manage' then
    perform private.emit_notification(
      'gongang-manager:' || target_profile_id::text || ':' || txid_current()::text,
      target_profile_id,
      (case when tg_op = 'INSERT' then 'gongang_manager_granted' else 'gongang_manager_revoked' end)::public.notification_kind,
      'normal', 'account', 'staff', actor_profile_id, '운영진', null,
      case when tg_op = 'INSERT'
        then '공강 관리 권한이 부여되었습니다.'
        else '공강 관리 권한이 해제되었습니다.'
      end,
      null, null, null, target_profile_id
    );
  end if;
  return coalesce(new, old);
end;
$$;
alter function private.notify_profile_permission_changed() owner to postgres;

create or replace function private.notify_group_anonymous_activity_restricted()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  notification_id uuid;
begin
  notification_id := private.emit_notification(
    'anonymous-activity-restricted:' || new.id::text,
    new.profile_id, 'anonymous_activity_restricted', 'high', 'moderation',
    'staff', new.restricted_by_profile_id, '운영진', null,
    '그룹 익명 활동이 제한되었습니다.', new.group_id
  );
  update public.notifications
  set detail = new.reason, restriction_expires_at = new.expires_at
  where id = notification_id;
  return new;
end;
$$;
alter function private.notify_group_anonymous_activity_restricted() owner to postgres;

create trigger post_comments_notify_created
after insert on public.post_comments
for each row execute function private.notify_comment_created();
create trigger post_mentions_notify_created
after insert on public.post_mentions
for each row execute function private.notify_post_mention();
create trigger comment_mentions_notify_created
after insert on public.comment_mentions
for each row execute function private.notify_comment_mention();
create trigger post_reactions_notify_created
after insert on public.post_reactions
for each row execute function private.notify_reaction_created();
create trigger comment_reactions_notify_created
after insert on public.comment_reactions
for each row execute function private.notify_reaction_created();
create trigger posts_notify_published
after insert or update of published_at on public.posts
for each row execute function private.notify_post_published();
create trigger group_join_requests_notify_created
after insert on public.group_join_requests
for each row execute function private.notify_group_join_requested();
create trigger group_memberships_notify_official_join
after insert on public.group_memberships
for each row execute function private.notify_official_group_joined();
create trigger groups_notify_changed
after update of visibility, join_method, audience_profile_types, identity_policy, posting_policy, hide_staff_roles on public.groups
for each row execute function private.notify_group_changed();
create trigger profiles_notify_changed
after update of status, role on public.profiles
for each row execute function private.notify_profile_changed();
create trigger profiles_notify_graduated
after update of type on public.profiles
for each row
when (old.type = 'student' and new.type = 'alumni')
execute function private.notify_profile_graduated();
create trigger profile_permissions_notify_changed
after insert or delete on public.profile_permissions
for each row execute function private.notify_profile_permission_changed();
create trigger group_anonymous_activity_restrictions_notify_created
after insert on private.group_anonymous_activity_restrictions
for each row execute function private.notify_group_anonymous_activity_restricted();

alter table public.notifications enable row level security;
create policy notifications_select_own on public.notifications
for select to authenticated
using (recipient_profile_id = private.current_profile_id());

alter table public.notification_preferences enable row level security;
create policy notification_preferences_deny_direct on public.notification_preferences
using (false) with check (false);

alter table private.web_push_subscriptions enable row level security;
create policy web_push_subscriptions_deny_client on private.web_push_subscriptions
using (false) with check (false);
alter table private.notification_event_keys enable row level security;
create policy notification_event_keys_deny_client on private.notification_event_keys
using (false) with check (false);
alter table private.notification_delivery_outbox enable row level security;
create policy notification_delivery_outbox_deny_client on private.notification_delivery_outbox
using (false) with check (false);
alter table private.notification_delivery_attempts enable row level security;
create policy notification_delivery_attempts_deny_client on private.notification_delivery_attempts
using (false) with check (false);
alter table private.notification_dispatcher_wakes enable row level security;
create policy notification_dispatcher_wakes_deny_client on private.notification_dispatcher_wakes
using (false) with check (false);

revoke all on function private.notification_push_allowed(public.notifications, timestamptz, timestamptz) from public;
revoke all on function private.notification_delivery_allowed(private.notification_delivery_outbox) from public;
revoke all on function private.enqueue_notification_push(uuid, text) from public;
revoke all on function private.enqueue_notification_email(uuid, text) from public;
revoke all on function private.enqueue_suspension_email(bigint, text) from public;
revoke all on function private.emit_notification(
  text, bigint, public.notification_kind, public.notification_importance,
  public.notification_category, public.notification_actor_identity, bigint,
  text, text, text, uuid, uuid, uuid, bigint, bigint, text
) from public;
revoke all on function private.cleanup_expired_notifications() from public;
revoke all on function private.invoke_notification_dispatcher() from public;
revoke all on function private.invoke_notification_dispatcher_if_due() from public;
revoke all on function private.comment_actor_display_name(public.notification_actor_identity, text) from public;
revoke all on function private.comment_reply_aggregate_key(uuid) from public;
revoke all on function private.sync_comment_reply_notification(uuid, uuid, bigint, uuid) from public;
revoke all on function private.notify_comment_created() from public;
revoke all on function private.mention_notification_title(text, boolean) from public;
revoke all on function private.emit_post_mention_notifications(uuid) from public;
revoke all on function private.notify_post_mention() from public;
revoke all on function private.notify_comment_mention() from public;
revoke all on function private.notify_reaction_created() from public;
revoke all on function private.notify_post_published() from public;
revoke all on function private.notify_group_join_requested() from public;
revoke all on function private.notify_official_group_joined() from public;
revoke all on function private.notify_official_groups_left(bigint, text[]) from public;
revoke all on function private.notify_group_changed() from public;
revoke all on function private.notify_profile_changed() from public;
revoke all on function private.notify_profile_graduated() from public;
revoke all on function private.notify_profile_permission_changed() from public;
revoke all on function private.notify_group_anonymous_activity_restricted() from public;

revoke all on function public.list_my_notifications(timestamptz, uuid, integer) from public;
grant execute on function public.list_my_notifications(timestamptz, uuid, integer) to authenticated;
revoke all on function public.mark_my_notification_read(uuid) from public;
grant execute on function public.mark_my_notification_read(uuid) to authenticated;
revoke all on function public.mark_all_my_notifications_read() from public;
grant execute on function public.mark_all_my_notifications_read() to authenticated;
revoke all on function public.mark_post_opened(uuid) from public, anon, authenticated;
grant execute on function public.mark_post_opened(uuid) to authenticated;
revoke all on function public.get_my_recent_unread_notification_count() from public;
grant execute on function public.get_my_recent_unread_notification_count() to authenticated;
revoke all on function public.get_my_notification_preferences() from public;
grant execute on function public.get_my_notification_preferences() to authenticated;
revoke all on function public.update_my_notification_preferences(boolean, boolean, boolean, boolean, boolean, boolean) from public;
grant execute on function public.update_my_notification_preferences(boolean, boolean, boolean, boolean, boolean, boolean) to authenticated;
revoke all on function public.set_my_group_notification_level(uuid, public.group_notification_level) from public;
grant execute on function public.set_my_group_notification_level(uuid, public.group_notification_level) to authenticated;
revoke all on function public.register_my_web_push_subscription(text, text, text, double precision) from public;
grant execute on function public.register_my_web_push_subscription(text, text, text, double precision) to authenticated;
revoke all on function public.unregister_my_web_push_subscription(text) from public;
grant execute on function public.unregister_my_web_push_subscription(text) to authenticated;
revoke all on function public.get_my_web_push_status(text) from public;
grant execute on function public.get_my_web_push_status(text) to authenticated;
revoke all on function public.resolve_my_notification_destination(uuid) from public;
grant execute on function public.resolve_my_notification_destination(uuid) to authenticated;
revoke all on function private.notification_push_content(uuid) from public;
revoke all on function public.claim_notification_deliveries(integer, integer) from public;
grant execute on function public.claim_notification_deliveries(integer, integer) to service_role;
revoke all on function public.prepare_notification_delivery(uuid, uuid) from public;
grant execute on function public.prepare_notification_delivery(uuid, uuid) to service_role;
revoke all on function public.complete_notification_delivery(uuid, uuid, text, integer, text) from public;
grant execute on function public.complete_notification_delivery(uuid, uuid, text, integer, text) to service_role;
revoke all on function public.next_message_delivery_at(integer) from public;
grant execute on function public.next_message_delivery_at(integer) to service_role;
revoke all on function public.set_my_message_preview_hidden(boolean) from public;
grant execute on function public.set_my_message_preview_hidden(boolean) to authenticated;
revoke all on function private.wake_notification_dispatcher() from public;

revoke maintain, references, trigger, truncate
on table public.notifications from anon, authenticated;
revoke all on table public.notifications from anon, authenticated;
grant select on table public.notifications to authenticated;
revoke maintain, references, trigger, truncate
on table public.notification_preferences from anon, authenticated;
revoke all on table public.notification_preferences from anon, authenticated;
revoke all on table private.web_push_subscriptions from anon, authenticated;
revoke all on table private.notification_event_keys from anon, authenticated;
revoke all on table private.notification_delivery_outbox from anon, authenticated;
revoke all on table private.notification_delivery_attempts from anon, authenticated;
revoke all on table private.notification_dispatcher_wakes from anon, authenticated;

grant references, trigger, truncate, maintain on table public.notifications to service_role;
grant references, trigger, truncate, maintain on table public.notification_preferences to service_role;

alter publication supabase_realtime add table public.notifications;

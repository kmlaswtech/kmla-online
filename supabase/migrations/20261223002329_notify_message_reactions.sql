SET local check_function_bodies = off;

ALTER TABLE "private"."notification_delivery_outbox"
  DROP CONSTRAINT "notification_delivery_outbox_message_event";

ALTER TABLE "private"."notification_delivery_outbox"
  ADD COLUMN "reaction_profile_id" bigint;

CREATE TABLE "private"."message_reaction_notification_keys" (
  "message_id" uuid   NOT NULL,
  "profile_id" bigint NOT NULL,
  CONSTRAINT "message_reaction_notification_keys_pkey" PRIMARY KEY (message_id, profile_id)
);

ALTER TABLE "private"."message_reaction_notification_keys"
  ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION private.enqueue_message_reaction_push()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SET search_path TO ''
  AS $function$
begin
  with recipients as (
    select member.profile_id, subscription.id as subscription_id
    from private.messages as message
    join public.conversation_members as member
      on member.conversation_id = message.conversation_id
      and member.profile_id = message.sender_id
      and member.left_at is null
    join private.web_push_subscriptions as subscription
      on subscription.profile_id = member.profile_id
      and subscription.gone_at is null
      and (subscription.expiration_time is null or subscription.expiration_time > now())
    where message.id = new.message_id
      and private.member_wants_message_reaction_push(member, message, new.profile_id)
      and not private.profile_suspended(member.profile_id)
  ), event as (
    insert into private.message_reaction_notification_keys (message_id, profile_id)
    select new.message_id, new.profile_id
    where exists (select 1 from recipients)
    on conflict do nothing
    returning message_id
  )
  insert into private.notification_delivery_outbox (
    message_id, message_event, reaction_profile_id,
    recipient_profile_id, subscription_id, channel, available_at, created_at
  )
  select event.message_id, 'reaction', new.profile_id,
    recipients.profile_id, recipients.subscription_id, 'web_push',
    clock_timestamp() + interval '2 seconds', clock_timestamp()
  from recipients cross join event;

  if found then
    perform private.wake_notification_dispatcher();
  end if;
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION private.member_wants_message_reaction_push (
  p_member     public.conversation_members,
  p_message    private.messages,
  p_reactor_id bigint
)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SET search_path TO ''
  AS $function$
  select p_message.sender_id = p_member.profile_id
    and p_reactor_id <> p_member.profile_id
    and p_message.deleted_at is null
    and p_message.system_kind is null
    and p_member.left_at is null
    and p_message.sent_at >= p_member.joined_at
    and not p_member.mentions_only
    and (p_member.muted_until is null or p_member.muted_until <= now())
    and exists (
      select 1 from public.conversation_members as reactor
      where reactor.conversation_id = p_message.conversation_id
        and reactor.profile_id = p_reactor_id
        and reactor.left_at is null
    );
$function$;

CREATE OR REPLACE FUNCTION private.message_delivery_allowed (
  p_delivery private.notification_delivery_outbox
)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  select exists (
    select 1
    from private.messages as message
    join private.web_push_subscriptions as subscription
      on subscription.id = p_delivery.subscription_id
      and subscription.profile_id = p_delivery.recipient_profile_id
      and subscription.gone_at is null
      and (subscription.expiration_time is null or subscription.expiration_time > now())
    join public.conversation_members as member
      on member.conversation_id = message.conversation_id
      and member.profile_id = p_delivery.recipient_profile_id
      and member.left_at is null
      and message.sent_at >= member.joined_at
    where message.id = p_delivery.message_id
      and message.deleted_at is null
      and private.member_wants_message_push(member, message)
      and (member.last_read_sent_at, member.last_read_message_id) < (message.sent_at, message.id)
      and (
        not exists (
          select 1
          from private.notification_delivery_outbox as newer
          join private.messages as newer_message on newer_message.id = newer.message_id
          where newer.subscription_id = p_delivery.subscription_id
            and newer.id <> p_delivery.id
            and newer.message_event is null
            and newer.status in ('pending', 'leased')
            and newer_message.conversation_id = message.conversation_id
            and (newer_message.sent_at, newer_message.id) > (message.sent_at, message.id)
        )
        or exists (
          select 1
          from private.notification_delivery_outbox as skipped
          join private.messages as skipped_message on skipped_message.id = skipped.message_id
          where skipped.subscription_id = p_delivery.subscription_id
            and skipped.status = 'suppressed'
            and skipped.message_event is null
            and skipped_message.conversation_id = message.conversation_id
            and skipped_message.deleted_at is null
            and skipped_message.sent_at <= now() - interval '10 seconds'
            and (member.last_read_sent_at, member.last_read_message_id)
              < (skipped_message.sent_at, skipped_message.id)
            and skipped_message.sent_at > coalesce(
              (
                select max(sent_message.sent_at)
                from private.notification_delivery_outbox as sent
                join private.messages as sent_message on sent_message.id = sent.message_id
                where sent.subscription_id = p_delivery.subscription_id
                  and sent.status = 'sent'
                  and sent.message_event is null
                  and sent_message.conversation_id = message.conversation_id
              ),
              '-infinity'
            )
        )
      )
  );
$function$;

CREATE OR REPLACE FUNCTION private.message_reaction_delivery_allowed (
  p_delivery private.notification_delivery_outbox
)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  select exists (
    select 1
    from private.messages as message
    join private.message_reactions as reaction
      on reaction.message_id = message.id
      and reaction.profile_id = p_delivery.reaction_profile_id
    join public.conversation_members as member
      on member.conversation_id = message.conversation_id
      and member.profile_id = p_delivery.recipient_profile_id
      and member.left_at is null
    join private.web_push_subscriptions as subscription
      on subscription.id = p_delivery.subscription_id
      and subscription.profile_id = p_delivery.recipient_profile_id
      and subscription.gone_at is null
      and (subscription.expiration_time is null or subscription.expiration_time > now())
    where message.id = p_delivery.message_id
      and private.member_wants_message_reaction_push(member, message, reaction.profile_id)
  );
$function$;

CREATE OR REPLACE FUNCTION private.message_reaction_push_content (
  p_message_id uuid,
  p_reactor_id bigint
)
  RETURNS TABLE (
    conversation_id uuid,
    title           text,
    body            text
  )
  LANGUAGE sql
  STABLE
  STRICT
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  select
    message.conversation_id,
    left(case conversation.type
      when 'group' then conversation.name
      else reactor.name
    end, 160),
    left(
      case conversation.type
        when 'group' then coalesce(nickname.nickname, reactor.name) || '님이 '
        else ''
      end || '회원님의 메시지에 ' ||
      case reaction.reaction
        when 'like' then '👍'
        when 'love' then '❤️'
        when 'haha' then '😆'
        when 'wow' then '😮'
        when 'sad' then '😢'
        when 'angry' then '😡'
      end || ' 공감했습니다.',
      240
    )
  from private.messages as message
  join public.conversations as conversation on conversation.id = message.conversation_id
  join private.message_reactions as reaction
    on reaction.message_id = message.id and reaction.profile_id = p_reactor_id
  join public.profiles as reactor on reactor.id = reaction.profile_id
  left join private.conversation_nicknames as nickname
    on nickname.conversation_id = conversation.id and nickname.profile_id = reactor.id
  where message.id = p_message_id;
$function$;

CREATE OR REPLACE FUNCTION private.notification_delivery_allowed (
  p_delivery private.notification_delivery_outbox
)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.claim_notification_deliveries (
  p_limit         integer DEFAULT 50,
  p_lease_seconds integer DEFAULT 120
)
  RETURNS TABLE (
    delivery_id     uuid,
    lease_id        uuid,
    channel         private.notification_delivery_channel,
    endpoint        text,
    p256dh          text,
    auth            text,
    recipient_email text,
    notification_id uuid,
    message_id      uuid,
    conversation_id uuid,
    importance      public.notification_importance,
    category        public.notification_category,
    grouping_key    uuid,
    title           text,
    body            text,
    tag             text,
    message_event   text
  )
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.mark_message_reactions_seen (
  p_conversation_id uuid,
  p_message_ids     uuid[],
  p_changed_ats     timestamp with time zone[]
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  caller_profile_id bigint := private.current_profile_id();
begin
  if caller_profile_id is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;

  update private.notification_delivery_outbox as delivery
  set status = 'suppressed', completed_at = now(),
    lease_id = null, lease_expires_at = null,
    last_error_code = 'reaction_seen'
  from unnest(p_message_ids, p_changed_ats) as seen(message_id, changed_at)
  join private.messages as message
    on message.id = seen.message_id
    and message.conversation_id = p_conversation_id
    and message.sender_id = caller_profile_id
  where delivery.message_id = message.id
    and delivery.recipient_profile_id = caller_profile_id
    and delivery.message_event = 'reaction'
    and delivery.status in ('pending', 'leased')
    and delivery.created_at <= seen.changed_at;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."mark_message_reactions_seen"(uuid, uuid[], timestamp WITH time zone[]) FROM PUBLIC, "anon", "service_role";

ALTER TABLE "private"."notification_delivery_outbox"
  ADD CONSTRAINT "notification_delivery_outbox_message_event"
    CHECK ((((message_event IS NULL) AND (reaction_profile_id IS NULL)) OR ((NOT (message_event IS DISTINCT FROM 'deleted'::text)) AND (message_id IS
    NOT NULL) AND (reaction_profile_id IS NULL)) OR ((NOT (message_event IS DISTINCT FROM 'reaction'::text)) AND (message_id IS NOT NULL) AND (reaction_profile_id IS NOT NULL))));

ALTER TABLE "private"."notification_delivery_outbox"
  ADD CONSTRAINT "notification_delivery_outbox_reaction_profile_id_fkey" FOREIGN KEY (reaction_profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE "private"."message_reaction_notification_keys"
  ADD CONSTRAINT "message_reaction_notification_keys_message_id_fkey" FOREIGN KEY (message_id) REFERENCES private.messages(id) ON DELETE CASCADE;

ALTER TABLE "private"."message_reaction_notification_keys"
  ADD CONSTRAINT "message_reaction_notification_keys_profile_id_fkey" FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

CREATE POLICY "message_reaction_notification_keys_deny_direct_access" ON "private"."message_reaction_notification_keys"
  FOR ALL
  TO "anon", "authenticated"
  USING (false);

REVOKE ALL ON TABLE private.message_reaction_notification_keys FROM PUBLIC, anon, authenticated;

CREATE TRIGGER message_reactions_notify
  AFTER INSERT ON private.message_reactions
  FOR EACH ROW
  EXECUTE FUNCTION private.enqueue_message_reaction_push();

REVOKE ALL ON FUNCTION "private"."enqueue_message_reaction_push"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."member_wants_message_reaction_push"(public.conversation_members, private.messages, bigint) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."message_reaction_delivery_allowed"(private.notification_delivery_outbox) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."message_reaction_push_content"(uuid, bigint) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "public"."mark_message_reactions_seen"(uuid, uuid[], timestamp WITH time zone[]) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."mark_message_reactions_seen"(uuid, uuid[], timestamp WITH time zone[]) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."mark_message_reactions_seen"(uuid, uuid[], timestamp WITH time zone[]) TO "postgres";

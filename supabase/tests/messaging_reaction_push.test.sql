begin;

create extension if not exists pgtap with schema extensions;
select plan(17);

create temp table profile_ids as
select
  (select id from public.profiles where auth_user_id = '10000000-0000-0000-0000-000000000001') as hong,
  (select id from public.profiles where auth_user_id = '10000000-0000-0000-0000-000000000100') as minjun,
  (select id from public.profiles where pub_id = 'saebyeok-24') as saebyeok;

insert into private.web_push_subscriptions (profile_id, endpoint, p256dh, auth)
select profile_id, 'https://push.example.test/reaction/' || label, repeat('p', 40), repeat('a', 16)
from profile_ids
cross join lateral (values (hong, 'hong'), (minjun, 'minjun'), (saebyeok, 'saebyeok')) as member(profile_id, label);

-- 홍길동 reacts to 김민준's original message, then changes and removes the reaction.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;
select public.set_message_reaction('d0000000-0000-0000-0000-000000000001', 'love');
reset role;

select results_eq(
  $$select recipient_profile_id, message_event
    from private.notification_delivery_outbox
    where message_id = 'd0000000-0000-0000-0000-000000000001'$$,
  $$values ((select minjun from profile_ids), 'reaction'::text)$$,
  'a direct reaction queues a push only to the message author'
);

set local role authenticated;
select throws_ok(
  $$select public.set_message_reaction('d0000000-0000-0000-0000-000000000001', 'care')$$,
  '22023', 'unsupported message reaction', 'care is limited to posts and comments'
);
select public.set_message_reaction('d0000000-0000-0000-0000-000000000001', 'haha');
select public.set_message_reaction('d0000000-0000-0000-0000-000000000002', 'love');
reset role;
select is(
  (select count(*) from private.notification_delivery_outbox where message_event = 'reaction'),
  1::bigint,
  'a reaction update and reacting to my own message do not queue additional pushes'
);

update private.notification_delivery_outbox set available_at = now() - interval '1 second'
where message_event = 'reaction';
set local role service_role;
create temp table direct_claim as select * from public.claim_notification_deliveries(50, 60);
reset role;

select results_eq(
  $$select title, body, tag, message_id from direct_claim where message_event = 'reaction'$$,
  $$values ('홍길동'::text, '회원님의 메시지에 😆 공감했습니다.'::text,
    'message:c0000000-0000-0000-0000-000000000001'::text,
    'd0000000-0000-0000-0000-000000000001'::uuid)$$,
  'the push identifies the reactor and current reaction and opens the conversation'
);

set local role authenticated;
select public.set_message_reaction('d0000000-0000-0000-0000-000000000001', null);
reset role;
set local role service_role;
select is(
  (select public.prepare_notification_delivery(delivery_id, lease_id) from direct_claim where message_event = 'reaction'),
  false,
  'removed reactions cannot send a claimed push'
);
reset role;

set local role authenticated;
select public.set_message_reaction('d0000000-0000-0000-0000-000000000001', 'love');
select public.set_message_reaction('d0000000-0000-0000-0000-000000000014', 'wow');
reset role;

select is(
  (select count(*) from private.notification_delivery_outbox
    where message_id = 'd0000000-0000-0000-0000-000000000001' and message_event = 'reaction'),
  1::bigint,
  're-adding a reaction does not spam the author'
);

select results_eq(
  $$select recipient_profile_id from private.notification_delivery_outbox
    where message_id = 'd0000000-0000-0000-0000-000000000014' and message_event = 'reaction'$$,
  $$values ((select minjun from profile_ids))$$,
  'only the author receives group chat reaction pushes, not other members'
);

update private.notification_delivery_outbox set available_at = now() - interval '1 second'
where message_event = 'reaction';
set local role service_role;
create temp table group_claim as select * from public.claim_notification_deliveries(50, 60);
reset role;

select results_eq(
  $$select title, body from group_claim where message_event = 'reaction'$$,
  $$values ('학생회 기획부'::text, '홍길동님이 회원님의 메시지에 😮 공감했습니다.'::text)$$,
  'group notification includes the conversation and reacting member'
);

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000100', true);
set local role authenticated;
select public.set_conversation_muted('c0000000-0000-0000-0000-000000000002', true);
reset role;
set local role service_role;
select is(
  (select public.prepare_notification_delivery(delivery_id, lease_id) from group_claim where message_event = 'reaction'),
  false,
  'muting a conversation suppresses a queued reaction push'
);
reset role;

set local role authenticated;
select public.set_conversation_muted('c0000000-0000-0000-0000-000000000001', true);
select public.set_conversation_notification_level('c0000000-0000-0000-0000-000000000002', 'mentions');
reset role;
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;
select public.set_message_reaction('d0000000-0000-0000-0000-000000000003', 'sad');
reset role;
select is(
  (select count(*) from private.notification_delivery_outbox
    where message_id = 'd0000000-0000-0000-0000-000000000003' and message_event = 'reaction'),
  0::bigint,
  'a muted direct chat does not queue a reaction push'
);

select is(
  (select count(*) from public.notifications where id in (
    select notification_id from private.notification_delivery_outbox where message_event = 'reaction'
  )),
  0::bigint,
  'reaction pushes do not create notification inbox rows'
);

-- An old message version must not acknowledge reactions added after it was loaded.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000100', true);
set local role authenticated;
select public.set_conversation_muted('c0000000-0000-0000-0000-000000000001', false);
select public.send_message(
  'c0000000-0000-0000-0000-000000000002',
  'e0000000-0000-0000-0000-000000000971', '멘션 전용'
);
reset role;

create temp table old_version as select changed_at from private.messages
where id = 'd0000000-0000-0000-0000-000000000003';
grant select on old_version to authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;
select public.set_message_reaction('d0000000-0000-0000-0000-000000000003', null);
select public.set_message_reaction('d0000000-0000-0000-0000-000000000003', 'love');
select public.set_message_reaction('e0000000-0000-0000-0000-000000000971', 'love');
reset role;

select is(
  (select count(*) from private.notification_delivery_outbox
    where message_id = 'e0000000-0000-0000-0000-000000000971' and message_event = 'reaction'),
  0::bigint,
  'mentions-only group setting does not queue ordinary reaction pushes'
);

create temp table current_version as select changed_at from private.messages
where id = 'd0000000-0000-0000-0000-000000000003';
grant select on current_version to authenticated;

set local role authenticated;
select public.mark_message_reactions_seen(
  'c0000000-0000-0000-0000-000000000001',
  array['d0000000-0000-0000-0000-000000000003'::uuid],
  array[(select changed_at from current_version)]
);
reset role;
select is(
  (select status::text from private.notification_delivery_outbox
    where message_id = 'd0000000-0000-0000-0000-000000000003' and message_event = 'reaction'),
  'pending',
  'another participant cannot acknowledge the author’s reaction alert'
);

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000100', true);
set local role authenticated;
select public.mark_message_reactions_seen(
  'c0000000-0000-0000-0000-000000000001',
  array['d0000000-0000-0000-0000-000000000003'::uuid],
  array[(select changed_at from old_version)]
);
reset role;
select is(
  (select status::text from private.notification_delivery_outbox
    where message_id = 'd0000000-0000-0000-0000-000000000003' and message_event = 'reaction'),
  'pending',
  'a stale version does not suppress a newer reaction'
);

set local role authenticated;
select public.mark_message_reactions_seen(
  'c0000000-0000-0000-0000-000000000001',
  array['d0000000-0000-0000-0000-000000000003'::uuid],
  array[(select changed_at from current_version)]
);
reset role;
select is(
  (select status::text from private.notification_delivery_outbox
    where message_id = 'd0000000-0000-0000-0000-000000000003' and message_event = 'reaction'),
  'suppressed',
  'an author viewing the current message version suppresses the reaction push'
);

select ok(
  not has_function_privilege('anon', 'public.mark_message_reactions_seen(uuid, uuid[], timestamptz[])', 'EXECUTE'),
  'anonymous callers cannot acknowledge reaction pushes'
);

-- Delivery cleanup must not forget that this reactor has already notified the author.
update private.notification_delivery_outbox
set completed_at = now() - interval '31 days'
where message_id = 'd0000000-0000-0000-0000-000000000003' and message_event = 'reaction';
select private.cleanup_expired_notifications();
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;
select public.set_message_reaction('d0000000-0000-0000-0000-000000000003', null);
select public.set_message_reaction('d0000000-0000-0000-0000-000000000003', 'love');
reset role;
select is(
  (select count(*) from private.notification_delivery_outbox
    where message_id = 'd0000000-0000-0000-0000-000000000003' and message_event = 'reaction'),
  0::bigint,
  're-adding a reaction after delivery retention expires does not notify again'
);

select * from finish();
rollback;

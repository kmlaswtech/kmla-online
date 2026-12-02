-- 두 단계 그룹 알림 수준. 한 수준이 인앱과 Web Push를 함께 정한다(기능 명세 §7.16, §14.2).
begin;

create extension if not exists pgtap with schema extensions;

-- seed 학생의 공개 ID는 reset마다 바뀐다. 이 테스트 안에서만 읽기 쉬운 ID를 붙인다.
update public.profiles set pub_id = 'seed-student-a' where auth_user_id = '10000000-0000-0000-0000-000000000001';
update public.profiles set pub_id = 'seed-student-b' where auth_user_id = '10000000-0000-0000-0000-000000000100';
select plan(8);

-- seed-student-a는 주말 산책단(…0005)의 관리자다.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;

select lives_ok(
  $$select public.set_my_group_notification_level('20000000-0000-0000-0000-000000000005', 'all')$$,
  'a member sets the group notification level'
);

select throws_ok(
  $$select public.set_my_group_notification_level('20000000-0000-0000-0000-000000000005', 'none')$$,
  '22P02',
  null,
  'there is no level that turns group content off'
);

select throws_ok(
  $$select public.set_my_group_notification_level('20000000-0000-0000-0000-000000000004', 'all')$$,
  '42501',
  null,
  'a non-member cannot set a level'
);

reset role;

create temporary table level_notifications (label text primary key, id uuid) on commit drop;

insert into level_notifications
select 'post-at-all', private.emit_notification(
  'level-test:post-at-all',
  (select id from public.profiles where pub_id = 'seed-student-a'),
  'group_posted', 'low', 'group', 'identified',
  (select id from public.profiles where pub_id = 'saebyeok-24'),
  '박새벽', null, '새 글', '20000000-0000-0000-0000-000000000005'
);

select ok(
  private.notification_push_allowed(
    (select notification from public.notifications as notification
     where notification.id = (select id from level_notifications where label = 'post-at-all')),
    now() - interval '1 day', null
  ),
  'a member at all receives new-post Push without a separate switch'
);

update public.group_memberships
set notification_level = 'direct'
where group_id = '20000000-0000-0000-0000-000000000005'
  and profile_id = (select id from public.profiles where pub_id = 'seed-student-a');

select ok(
  not private.notification_push_allowed(
    (select notification from public.notifications as notification
     where notification.id = (select id from level_notifications where label = 'post-at-all')),
    now() - interval '1 day', null
  ),
  'a member at direct no longer receives new-post Push'
);

insert into level_notifications
select 'comment-at-direct', private.emit_notification(
  'level-test:comment-at-direct',
  (select id from public.profiles where pub_id = 'seed-student-a'),
  'post_commented', 'normal', 'content', 'identified',
  (select id from public.profiles where pub_id = 'saebyeok-24'),
  '박새벽', null, '댓글', '20000000-0000-0000-0000-000000000005'
);

select isnt(
  (select id from level_notifications where label = 'comment-at-direct'),
  null,
  'a member at direct still receives direct activity in the inbox'
);

select ok(
  private.notification_push_allowed(
    (select notification from public.notifications as notification
     where notification.id = (select id from level_notifications where label = 'comment-at-direct')),
    now() - interval '1 day', null
  ),
  'direct activity reaches Push at the direct level'
);

update public.notification_preferences set content_push_enabled = false
where profile_id = (select id from public.profiles where pub_id = 'seed-student-a');
insert into public.notification_preferences (profile_id, content_push_enabled)
select id, false from public.profiles where pub_id = 'seed-student-a'
on conflict (profile_id) do nothing;

select ok(
  not private.notification_push_allowed(
    (select notification from public.notifications as notification
     where notification.id = (select id from level_notifications where label = 'comment-at-direct')),
    now() - interval '1 day', null
  ),
  'the category Push switch still turns direct activity Push off'
);

select * from finish();
rollback;

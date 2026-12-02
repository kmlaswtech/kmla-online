-- 그룹 알림 수준(기능 명세 §7.16). 멤버 값이 비어 있으면 그룹의 알림 기본값을 따르고, 한 수준이
-- 인앱과 Web Push를 함께 정한다(§14.2).
begin;

create extension if not exists pgtap with schema extensions;

-- seed 학생의 공개 ID는 reset마다 바뀐다. 이 테스트 안에서만 읽기 쉬운 ID를 붙인다.
update public.profiles set pub_id = 'seed-student-a' where auth_user_id = '10000000-0000-0000-0000-000000000001';
update public.profiles set pub_id = 'seed-student-b' where auth_user_id = '10000000-0000-0000-0000-000000000100';
select plan(11);

create temporary table level_notifications (label text primary key, id uuid) on commit drop;

-- 새 멤버는 기본값을 따른다. 주말 산책단(…0005)에 seed-student-b가 새로 가입한다.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000100', true);
set local role authenticated;

insert into public.group_memberships (group_id, profile_id)
values ('20000000-0000-0000-0000-000000000005', private.current_profile_id());

select is(
  (select notification_level from public.group_memberships
   where group_id = '20000000-0000-0000-0000-000000000005'
     and profile_id = private.current_profile_id()),
  null::public.group_notification_level,
  'a new member follows the group default'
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

insert into level_notifications
select 'post', private.emit_notification(
  'level-test:post',
  (select id from public.profiles where pub_id = 'seed-student-b'),
  'group_posted', 'low', 'group', 'identified',
  (select id from public.profiles where pub_id = 'saebyeok-24'),
  '박새벽', null, '새 글', '20000000-0000-0000-0000-000000000005'
);

create temporary view post_push_allowed as
select private.notification_push_allowed(notification, now() - interval '1 day', null) as allowed
from public.notifications as notification
where notification.id = (select id from level_notifications where label = 'post');

select ok(
  (select allowed from post_push_allowed),
  'a member following an all default receives new-post Push'
);

-- 운영진이 기본값을 바꾸면 기본값을 따르는 멤버에게 바로 적용된다(§7.14).
update public.groups set default_notification_level = 'direct'
where id = '20000000-0000-0000-0000-000000000005';

select ok(
  not (select allowed from post_push_allowed),
  'lowering the group default stops new-post Push for members following it'
);

update public.groups set default_notification_level = 'all'
where id = '20000000-0000-0000-0000-000000000005';

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000100', true);
set local role authenticated;

select lives_ok(
  $$select public.set_my_group_notification_level('20000000-0000-0000-0000-000000000005', 'direct')$$,
  'a member chooses direct activity explicitly'
);

reset role;

select ok(
  not (select allowed from post_push_allowed),
  'an explicit direct choice overrides an all default'
);

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000100', true);
set local role authenticated;

select lives_ok(
  $$select public.set_my_group_notification_level('20000000-0000-0000-0000-000000000005', null)$$,
  'a member returns to the group default'
);

select is(
  (select notification_level from public.group_memberships
   where group_id = '20000000-0000-0000-0000-000000000005'
     and profile_id = private.current_profile_id()),
  null::public.group_notification_level,
  'returning to the default clears the explicit choice'
);

reset role;

-- 새 글 알림은 실제 수준이 전체인 멤버에게만 만든다. seed-student-a가 쓰고, pureum-23은 직접 관련을
-- 고르고, 나머지 멤버는 기본값(전체)을 따른다.
update public.group_memberships set notification_level = 'direct'
where group_id = '20000000-0000-0000-0000-000000000005'
  and profile_id = (select id from public.profiles where pub_id = 'pureum-23');

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;
select public.create_group_post(
  '20000000-0000-0000-0000-000000000005', '수준 확인 글', '본문', 'identified'
);
reset role;

create temporary view posted_recipients as
select profile.pub_id
from public.notifications as notification
join public.profiles as profile on profile.id = notification.recipient_profile_id
where notification.kind = 'group_posted' and notification.title = '수준 확인 글';

select set_eq(
  $$select pub_id from posted_recipients$$,
  array['seed-student-b', 'hanbyeol-25', 'saebyeok-24'],
  'members following an all default get the new post in the inbox'
);

select ok(
  not exists (select 1 from posted_recipients where pub_id = 'pureum-23'),
  'a member who chose direct activity gets no new-post notification'
);

select * from finish();
rollback;

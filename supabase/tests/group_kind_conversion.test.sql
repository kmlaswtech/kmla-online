-- 그룹 종류 전환(기능 명세 §7.21).
begin;

create extension if not exists pgtap with schema extensions;

-- seed 학생의 공개 ID는 reset마다 바뀐다. 이 테스트 안에서만 읽기 쉬운 ID를 붙인다.
update public.profiles set pub_id = 'seed-student-a' where auth_user_id = '10000000-0000-0000-0000-000000000001';
update public.profiles set pub_id = 'seed-student-b' where auth_user_id = '10000000-0000-0000-0000-000000000100';
select plan(37);

-- seed: 학생 seed-student-a·seed-student-b(29기), 앱 관리자 kim-admin(30기 학생), 졸업생, 교사 jung-teacher.
-- saebyeok-24(졸업생)를 두 번째 앱 관리자로 세운다. 로그인 계정이 없어 테스트용으로 붙인다.
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
values ('00000000-0000-0000-0000-000000000000', '20000000-0000-0000-0000-000000000024',
  'authenticated', 'authenticated', 'saebyeok-kind-conversion@kmla.hs.kr', '', now(), now());
update public.profiles
set auth_user_id = '20000000-0000-0000-0000-000000000024', role = 'admin'
where pub_id = 'saebyeok-24';

create temporary table conversion_groups (
  label text primary key,
  group_id uuid not null
) on commit drop;
grant all on conversion_groups to authenticated;

-- kim-admin이 비공개 승인 가입 비공식 그룹을 만든다.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000098', true);
set local role authenticated;

insert into conversion_groups
select 'club', created.group_id
from public.create_group(
  p_kind => 'unofficial',
  p_name => '로봇 동아리',
  p_visibility => 'private',
  p_join_method => 'approval'
) as created;

reset role;

-- seed-student-a는 매니저, jung-teacher는 관리자, hanbyeol-25는 멤버다.
insert into public.group_memberships (group_id, profile_id, role)
select target.group_id, profile.id, member.role::public.group_member_role
from conversion_groups as target
cross join (values
  ('seed-student-a', 'manager'),
  ('jung-teacher', 'admin'),
  ('hanbyeol-25', 'member')
) as member(pub_id, role)
join public.profiles as profile on profile.pub_id = member.pub_id
where target.label = 'club';

-- seed-student-b(가입 대상 안)와 pureum-23(가입 대상 밖)이 가입을 요청해 둔다.
insert into public.group_join_requests (group_id, profile_id)
select target.group_id, profile.id
from conversion_groups as target
join public.profiles as profile on profile.pub_id in ('seed-student-b', 'pureum-23')
where target.label = 'club';

insert into private.group_invites (group_id, token, created_by, expires_at, allowed_profile_types)
select target.group_id, md5('kind-conversion'), profile.id, now() + interval '1 hour', array['student']::public.profile_type[]
from conversion_groups as target
join public.profiles as profile on profile.pub_id = 'kim-admin'
where target.label = 'club';

create temporary view conversion_members as
select target.label, profile.pub_id, membership.role
from conversion_groups as target
join public.group_memberships as membership on membership.group_id = target.group_id
join public.profiles as profile on profile.id = membership.profile_id;
grant select on conversion_members to authenticated;

create temporary view conversion_notifications as
select profile.pub_id, notification.kind, notification.group_id
from public.notifications as notification
join public.profiles as profile on profile.id = notification.recipient_profile_id;
grant select on conversion_notifications to authenticated;

-- 공식 전환 미리보기는 비공식 그룹에도 쓴다.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000098', true);
set local role authenticated;

select results_eq(
  $$select added_count, removed_count
    from public.preview_official_group_eligibility(
      (select group_id from conversion_groups where label = 'club'),
      'profile_types', array['student']::public.profile_type[], null)$$,
  $$values (2::bigint, 2::bigint)$$,
  'previewing an unofficial group counts who would join and who would leave'
);

reset role;

-- 앱 관리자가 아닌 그룹 관리자는 공식으로 전환할 수 없다.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000099', true);
set local role authenticated;

select throws_ok(
  $$select * from public.convert_group_to_official(
      (select group_id from conversion_groups where label = 'club'),
      'profile_types', array['student']::public.profile_type[], null)$$,
  '42501',
  null,
  'a group admin who is not an app admin cannot convert to official'
);

reset role;

-- 그룹 운영진이 아닌 앱 관리자도 공식으로 전환할 수 없다.
select set_config('request.jwt.claim.sub', '20000000-0000-0000-0000-000000000024', true);
set local role authenticated;

select throws_ok(
  $$select * from public.convert_group_to_official(
      (select group_id from conversion_groups where label = 'club'),
      'profile_types', array['student']::public.profile_type[], null)$$,
  '42501',
  null,
  'an app admin outside the group staff cannot convert to official'
);

-- 운영진이 아닌 앱 관리자에게는 비공식 그룹의 명부 구성을 세어 주지 않는다.
select throws_ok(
  $$select * from public.preview_official_group_eligibility(
      (select group_id from conversion_groups where label = 'club'),
      'profile_types', array['student']::public.profile_type[], null)$$,
  '42501',
  null,
  'an app admin outside the group staff cannot preview its conversion'
);

reset role;

-- 같은 이름의 공식 그룹이 있으면 전환하지 않는다.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000098', true);
set local role authenticated;

insert into conversion_groups
select 'duplicate-name', created.group_id
from public.create_group(
  p_kind => 'unofficial',
  p_name => ' 학교 공지 ',
  p_visibility => 'private',
  p_join_method => 'approval'
) as created;

select throws_ok(
  $$select * from public.convert_group_to_official(
      (select group_id from conversion_groups where label = 'duplicate-name'),
      'everyone', null, null)$$,
  '23505',
  null,
  'an official group with the same name blocks the conversion'
);

select results_eq(
  $$select added_count, removed_count
    from public.convert_group_to_official(
      (select group_id from conversion_groups where label = 'club'),
      'profile_types', array['student']::public.profile_type[], null)$$,
  $$values (2::bigint, 2::bigint)$$,
  'the staff app admin converts to official and gets the sync counts'
);

select throws_ok(
  $$select * from public.convert_group_to_official(
      (select group_id from conversion_groups where label = 'club'),
      'everyone', null, null)$$,
  '55000',
  null,
  'an official group cannot be converted to official again'
);

reset role;

select results_eq(
  $$select kind::text, visibility::text, join_method::text, audience_profile_types::text[],
      eligibility::text, eligible_profile_types::text[]
    from public.groups where id = (select group_id from conversion_groups where label = 'club')$$,
  $$values ('official', null::text, null::text, null::text[], 'profile_types', array['student'])$$,
  'the group becomes official with only an eligibility target'
);

select set_eq(
  $$select pub_id, role::text from conversion_members where label = 'club'$$,
  $$values ('kim-admin', 'owner'), ('seed-student-a', 'manager'), ('seed-student-b', 'member'),
      ('saebyeok-24', 'admin')$$,
  'eligible members stay with their roles, ineligible members leave, and app admins join as admins'
);

select is(
  (select member_count from public.groups where id = (select group_id from conversion_groups where label = 'club')),
  4::bigint,
  'the member count follows the sync'
);

select is(
  (select count(*) from public.group_join_requests
   where group_id = (select group_id from conversion_groups where label = 'club')),
  0::bigint,
  'pending join requests are cleared'
);

select is(
  (select count(*) from private.group_invites
   where group_id = (select group_id from conversion_groups where label = 'club')),
  0::bigint,
  'the invite link is revoked'
);

select is(
  (select count(*) from conversion_notifications where pub_id = 'pureum-23' and kind = 'group_join_rejected'),
  1::bigint,
  'an ineligible requester is told the request was rejected'
);

select is(
  (select count(*) from conversion_notifications where pub_id = 'seed-student-b' and kind = 'official_group_joined'),
  1::bigint,
  'an eligible requester is told about the automatic join'
);

select is(
  (select count(*) from conversion_notifications where pub_id = 'hanbyeol-25' and kind = 'official_group_left'),
  1::bigint,
  'a removed member is told about leaving'
);

select is(
  (select count(*) from conversion_notifications where pub_id = 'seed-student-a' and kind = 'group_kind_changed'),
  1::bigint,
  'a member who stays is told about the conversion'
);

select is(
  (select count(*) from conversion_notifications
   where pub_id in ('kim-admin', 'seed-student-b', 'saebyeok-24', 'hanbyeol-25', 'jung-teacher')
     and kind = 'group_kind_changed'),
  0::bigint,
  'the converting admin and members who joined or left are not told about the conversion'
);

select is(
  (select count(*) from conversion_notifications where kind = 'group_policy_changed'),
  0::bigint,
  'the conversion does not also announce a policy change'
);

-- 앱 관리자가 아니면 비공식으로 전환할 수 없다. 그룹 소유자라도 마찬가지다.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;

select throws_ok(
  $$select public.convert_group_to_unofficial(
      (select group_id from conversion_groups where label = 'club'), 'private', 'approval', null)$$,
  '42501',
  null,
  'a non-admin member cannot convert to unofficial'
);

reset role;

select set_config('request.jwt.claim.sub', '20000000-0000-0000-0000-000000000024', true);
set local role authenticated;

select throws_ok(
  $$select public.convert_group_to_unofficial(
      (select group_id from conversion_groups where label = 'club'), 'private', 'open', null)$$,
  '22023',
  null,
  'a private group still requires approval'
);

select throws_ok(
  $$select public.convert_group_to_unofficial(
      (select group_id from conversion_groups where label = 'club'), 'public', 'open', null)$$,
  '22023',
  null,
  'a public group requires an audience'
);

select lives_ok(
  $$select public.convert_group_to_unofficial(
      (select group_id from conversion_groups where label = 'club'), 'private', 'approval', null)$$,
  'any app admin converts an official group to unofficial'
);

select throws_ok(
  $$select public.convert_group_to_unofficial(
      (select group_id from conversion_groups where label = 'club'), 'private', 'approval', null)$$,
  '55000',
  null,
  'an unofficial group cannot be converted to unofficial again'
);

reset role;

select results_eq(
  $$select kind::text, visibility::text, join_method::text, audience_profile_types::text[],
      eligibility::text, eligible_profile_types::text[]
    from public.groups where id = (select group_id from conversion_groups where label = 'club')$$,
  $$values ('unofficial', 'private', 'approval', null::text[], null::text, null::text[])$$,
  'the group becomes unofficial with the chosen visibility and joining method'
);

select set_eq(
  $$select pub_id, role::text from conversion_members where label = 'club'$$,
  $$values ('kim-admin', 'owner'), ('seed-student-a', 'manager'), ('seed-student-b', 'member'),
      ('saebyeok-24', 'admin')$$,
  'every membership and role stays, app admins included'
);

select is(
  (select count(*) from conversion_notifications where pub_id = 'seed-student-a' and kind = 'group_kind_changed'),
  2::bigint,
  'members are told about the conversion back'
);

select is(
  (select count(*) from conversion_notifications where pub_id = 'saebyeok-24' and kind = 'group_kind_changed'),
  0::bigint,
  'the converting admin is not told about their own conversion'
);

select is(
  (select count(*) from conversion_notifications where kind = 'group_policy_changed'),
  0::bigint,
  'the conversion back does not announce a policy change'
);

-- 공식 그룹 멤버는 나갈 수 없었지만, 비공식이 되면 나갈 수 있다.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000100', true);
set local role authenticated;

with left_membership as (
  delete from public.group_memberships
  where group_id = (select group_id from conversion_groups where label = 'club')
    and profile_id = private.current_profile_id()
  returning 1
)
select is(
  (select count(*) from left_membership),
  1::bigint,
  'a member can leave after the conversion to unofficial'
);

reset role;

-- 사용자 지정 주소가 있는 공식 그룹도 비공개로 전환한다. 주소는 그대로 둔다.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000098', true);
set local role authenticated;

insert into conversion_groups
select 'custom-slug', created.group_id
from public.create_group(
  p_kind => 'official',
  p_name => '로보틱스 공식',
  p_slug => 'robotics',
  p_eligibility => 'everyone'
) as created;

select lives_ok(
  $$select public.convert_group_to_unofficial(
      (select group_id from conversion_groups where label = 'custom-slug'), 'private', 'approval', null)$$,
  'an official group with a custom address converts to private'
);

reset role;

select results_eq(
  $$select slug, slug_is_custom, visibility::text
    from public.groups where id = (select group_id from conversion_groups where label = 'custom-slug')$$,
  $$values ('robotics', true, 'private')$$,
  'the custom address survives the conversion to private'
);

-- 공개로 전환할 때는 공개 대상을 함께 정한다.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000098', true);
set local role authenticated;

insert into conversion_groups
select 'public-target', created.group_id
from public.create_group(
  p_kind => 'official',
  p_name => '공개 전환 공식',
  p_eligibility => 'everyone'
) as created;

select lives_ok(
  $$select public.convert_group_to_unofficial(
      (select group_id from conversion_groups where label = 'public-target'),
      'public', 'open', array['student', 'alumni']::public.profile_type[])$$,
  'an app admin converts an official group to a public open group'
);

reset role;

select results_eq(
  $$select visibility::text, join_method::text, audience_profile_types::text[]
    from public.groups where id = (select group_id from conversion_groups where label = 'public-target')$$,
  $$values ('public', 'open', array['student', 'alumni'])$$,
  'a public conversion keeps the chosen audience'
);

-- 직접 수정으로는 여전히 종류를 바꿀 수 없다.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000098', true);
set local role authenticated;

select throws_ok(
  $$update public.groups set kind = 'official'
    where id = (select group_id from conversion_groups where label = 'public-target')$$,
  '42501',
  null,
  'clients cannot change the kind through the table'
);

reset role;

select ok(
  not has_function_privilege('anon', 'public.convert_group_to_official(uuid, public.group_eligibility, public.profile_type[], smallint[])', 'execute')
  and not has_function_privilege('anon', 'public.convert_group_to_unofficial(uuid, public.group_visibility, public.group_join_method, public.profile_type[])', 'execute'),
  'anonymous callers cannot run the conversions'
);

-- 교사는 앱 관리자여도 공식 그룹을 만들 수 없으므로(§7.1) 공식으로 전환할 수도 없다.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000099', true);
set local role authenticated;

insert into conversion_groups
select 'teacher-club', created.group_id
from public.create_group(
  p_kind => 'unofficial',
  p_name => '교사 연구회',
  p_visibility => 'private',
  p_join_method => 'approval'
) as created;

reset role;

update public.profiles set role = 'admin' where pub_id = 'jung-teacher';

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000099', true);
set local role authenticated;

select throws_ok(
  $$select * from public.convert_group_to_official(
      (select group_id from conversion_groups where label = 'teacher-club'), 'everyone', null, null)$$,
  '42501',
  null,
  'a teacher app admin cannot convert to official'
);

select lives_ok(
  $$select public.convert_group_to_unofficial(
      (select id from public.groups where slug = 'school-notices'), 'private', 'approval', null)$$,
  'a teacher app admin can still convert an official group to unofficial'
);

reset role;

select * from finish();
rollback;

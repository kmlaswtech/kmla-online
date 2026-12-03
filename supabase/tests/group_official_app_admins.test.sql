-- 앱 관리자는 가입 대상과 관계없이 모든 공식 그룹에 그룹 관리자로 자동 가입한다(기능 명세 §2.1, §7.1,
-- ADR-0004). 역할은 고정이고, 앱 관리자 권한을 잃으면 일반 동기화 규칙으로 돌아간다.
begin;

create extension if not exists pgtap with schema extensions;
select plan(16);

update public.profiles set pub_id = 'seed-student-b' where auth_user_id = '10000000-0000-0000-0000-000000000100';

create temporary view official_roles as
select group_record.slug, profile.pub_id, membership.role
from public.group_memberships as membership
join public.groups as group_record on group_record.id = membership.group_id
join public.profiles as profile on profile.id = membership.profile_id
where group_record.kind = 'official';
grant select on official_roles to authenticated;

-- legacy-member(20기 졸업생)는 재학생 대상인 학교 공지의 가입 대상이 아니다.
update public.profiles set role = 'admin' where pub_id = 'legacy-member';

select is(
  (select role from official_roles where slug = 'school-notices' and pub_id = 'legacy-member'),
  'admin'::public.group_member_role,
  'a new app admin joins every official group as a group admin, outside the target too'
);

update public.profiles set role = 'admin' where pub_id = 'jung-teacher';

select is(
  (select role from official_roles where slug = 'school-notices' and pub_id = 'jung-teacher'),
  'admin'::public.group_member_role,
  'a teacher app admin joins as well'
);

-- 이미 가입 대상인 멤버가 앱 관리자가 되면 역할만 올린다.
update public.profiles set role = 'admin' where pub_id = 'seed-student-b';

select is(
  (select role from official_roles where slug = 'school-notices' and pub_id = 'seed-student-b'),
  'admin'::public.group_member_role,
  'an eligible member is raised to group admin'
);

create temporary table legacy_membership on commit drop as
select membership.id
from public.group_memberships as membership
where membership.group_id = (select id from public.groups where slug = 'school-notices')
  and membership.profile_id = (select id from public.profiles where pub_id = 'legacy-member');
grant select on legacy_membership to authenticated;

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000098', true);
set local role authenticated;

create temporary table created_official (group_id uuid) on commit drop;
grant all on created_official to authenticated;

insert into created_official
select created.group_id
from public.create_group(
  p_kind => 'official', p_name => '30기 공지',
  p_eligibility => 'cohorts', p_eligible_cohorts => array[30]::smallint[]
) as created;

select set_eq(
  $$select pub_id || ':' || role
    from official_roles
    where slug = (select slug from public.groups where id = (select group_id from created_official))$$,
  array['kim-admin:owner', 'legacy-member:admin', 'jung-teacher:admin', 'seed-student-b:admin'],
  'a new official group starts with its owner and every app admin as group admins'
);

select results_eq(
  $$select added_count, removed_count from public.update_official_group_eligibility(
    (select group_id from created_official), 'cohorts', null, array[25]::smallint[]
  )$$,
  $$values (1::bigint, 0::bigint)$$,
  'a target change never removes app admins'
);

select throws_ok(
  $$select public.update_group_member_role(
    (select id from public.groups where slug = 'school-notices'),
    (select id from legacy_membership),
    'member'
  )$$,
  '42501',
  'app administrators keep their official group role',
  'the owner cannot change an app admin''s group role'
);

reset role;

select is(
  (select count(*) from public.notifications as notification
   join public.profiles as profile on profile.id = notification.recipient_profile_id
   where notification.kind = 'official_group_joined'
     and notification.group_id = (select group_id from created_official)
     and profile.pub_id in ('legacy-member', 'jung-teacher', 'seed-student-b')),
  0::bigint,
  'app admins are not told about each official group they join'
);

update public.group_memberships set role = 'member'
where group_id = (select id from public.groups where slug = 'school-notices')
  and profile_id = (select id from public.profiles where pub_id = 'legacy-member');

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000098', true);
set local role authenticated;

select lives_ok(
  $$select * from public.update_official_group_eligibility(
    (select id from public.groups where slug = 'school-notices'), 'profile_types',
    array['student']::public.profile_type[], null
  )$$,
  'a sync runs on the group'
);

select is(
  (select role from official_roles where slug = 'school-notices' and pub_id = 'legacy-member'),
  'admin'::public.group_member_role,
  'a sync restores an app admin''s group admin role'
);

select ok(
  exists (select 1 from public.groups where slug = 'school-notices'),
  'an app admin reads official groups'
);

reset role;

-- 앱 관리자에서 물러나면 일반 규칙을 따른다. 가입 대상 밖이면 빠진다.
update public.profiles set role = 'member' where pub_id = 'legacy-member';

select ok(
  not exists (select 1 from official_roles where slug = 'school-notices' and pub_id = 'legacy-member'),
  'a former app admin outside the target leaves'
);

select is(
  (select count(*) from public.notifications as notification
   join public.profiles as profile on profile.id = notification.recipient_profile_id
   where profile.pub_id = 'legacy-member' and notification.kind = 'official_group_left'),
  1::bigint,
  'leaving several groups at once sends one notification'
);

-- 가입 대상이면 일반 멤버로 내려간다.
update public.profiles set role = 'member' where pub_id = 'seed-student-b';

select is(
  (select role from official_roles where slug = 'school-notices' and pub_id = 'seed-student-b'),
  'member'::public.group_member_role,
  'a former app admin inside the target becomes a plain member'
);

-- 소유자는 앱 관리자에서 물러나도 소유자로 남는다.
update public.profiles set role = 'member' where pub_id = 'kim-admin';

select is(
  (select role from official_roles where slug = 'school-notices' and pub_id = 'kim-admin'),
  'owner'::public.group_member_role,
  'a former app admin who owns the group stays the owner'
);

select is(
  (select role from official_roles where slug = 'school-notices' and pub_id = 'jung-teacher'),
  'admin'::public.group_member_role,
  'other app admins keep their group admin role'
);

-- 명부는 역할을 관리하는 사람에게 앱 관리자의 역할이 고정임을 알린다. jung-teacher는 앱 관리자로
-- 남아 있고, seed-student-b는 물러나 일반 멤버다.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000099', true);
set local role authenticated;

select results_eq(
  $$select pub_id, role_locked
    from public.list_group_members((select id from public.groups where slug = 'school-notices')) as member
    where pub_id in ('jung-teacher', 'seed-student-b')
    order by pub_id$$,
  $$values ('jung-teacher'::text, true), ('seed-student-b'::text, false)$$,
  'the roster marks app admins whose role cannot change'
);

reset role;

select * from finish();
rollback;

-- 공식 그룹 가입 대상과 멤버십 동기화(기능 명세 §7.1, §7.14).
begin;

create extension if not exists pgtap with schema extensions;

-- seed 학생의 공개 ID는 reset마다 바뀐다. 이 테스트 안에서만 읽기 쉬운 ID를 붙인다.
update public.profiles set pub_id = 'seed-student-a' where auth_user_id = '10000000-0000-0000-0000-000000000001';
update public.profiles set pub_id = 'seed-student-b' where auth_user_id = '10000000-0000-0000-0000-000000000100';
select plan(30);

create temporary table official_targets (
  label text primary key,
  group_id uuid not null
) on commit drop;
grant all on official_targets to authenticated;

-- seed: 학생 seed-student-a·seed-student-b(29기), 앱 관리자 kim-admin(30기 학생), 졸업생 4명, 교사 1명.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000098', true);
set local role authenticated;

insert into official_targets
select 'cohort-29', created.group_id
from public.create_group(
  p_kind => 'official',
  p_name => '29기 공식',
  p_eligibility => 'cohorts',
  p_eligible_cohorts => array[29]::smallint[]
) as created;

insert into official_targets
select 'alumni-teachers', created.group_id
from public.create_group(
  p_kind => 'official',
  p_name => '졸업생·교사 공식',
  p_eligibility => 'profile_types',
  p_eligible_profile_types => array['alumni', 'teacher']::public.profile_type[]
) as created;

insert into official_targets
select 'everyone', created.group_id
from public.create_group(
  p_kind => 'official',
  p_name => '전체 공식',
  p_eligibility => 'everyone'
) as created;

insert into official_targets
select 'students-2', created.group_id
from public.create_group(
  p_kind => 'official',
  p_name => '재학생 공식 2',
  p_eligibility => 'profile_types',
  p_eligible_profile_types => array['student']::public.profile_type[]
) as created;

reset role;

create temporary view official_member_ids as
select target.label, profile.pub_id, membership.role
from official_targets as target
join public.group_memberships as membership on membership.group_id = target.group_id
join public.profiles as profile on profile.id = membership.profile_id;
grant select on official_member_ids to authenticated;

select set_eq(
  $$select pub_id from official_member_ids where label = 'cohort-29'$$,
  array['seed-student-a', 'seed-student-b', 'kim-admin'],
  'a cohort target auto-joins that cohort and keeps the creating owner'
);

select set_eq(
  $$select pub_id from official_member_ids where label = 'alumni-teachers'$$,
  array['hanbyeol-25', 'saebyeok-24', 'pureum-23', 'legacy-member', 'jung-teacher', 'kim-admin'],
  'a profile-type target auto-joins accepted alumni and teachers'
);

select set_eq(
  $$select pub_id from official_member_ids where label = 'everyone'$$,
  $$select pub_id from public.profiles where status = 'accepted' and deleted_at is null$$,
  'an everyone target auto-joins every accepted profile'
);

select is(
  (select count(*) from official_member_ids
   where label = 'everyone' and pub_id in ('pending-user', 'blocked-user')),
  0::bigint,
  'pending and blocked profiles are never auto-joined'
);

-- 복학생은 원래 기수와 함께 생활하는 기수에 모두 속한다.
update public.profiles
set cohort = 28, is_returning_student = true
where pub_id = 'seed-student-b';

select ok(
  exists (select 1 from official_member_ids where label = 'cohort-29' and pub_id = 'seed-student-b'),
  'a returning student of cohort 28 stays in the cohort-29 group'
);

update public.profiles
set is_returning_student = false
where pub_id = 'seed-student-b';

select ok(
  not exists (select 1 from official_member_ids where label = 'cohort-29' and pub_id = 'seed-student-b'),
  'leaving the target removes the membership'
);

select is(
  (select count(*) from public.notifications as notification
   join public.profiles as profile on profile.id = notification.recipient_profile_id
   where profile.pub_id = 'seed-student-b' and notification.kind = 'official_group_left'),
  1::bigint,
  'removal from a target sends one notification'
);

-- 졸업에는 예외가 없다. 재학생 대상 그룹에서 빠지고 졸업생 대상 그룹에 들어간다.
insert into official_targets
select 'students', group_record.id
from public.groups as group_record
where group_record.slug = 'school-notices';

update public.profiles
set type = 'alumni', class_no = null, dorm_room = null
where pub_id = 'seed-student-a';

select ok(
  not exists (select 1 from official_member_ids where label = 'students' and pub_id = 'seed-student-a'),
  'a graduate leaves a student-targeted group'
);

select ok(
  exists (select 1 from official_member_ids where label = 'alumni-teachers' and pub_id = 'seed-student-a'),
  'a graduate joins an alumni-targeted group'
);

select ok(
  exists (select 1 from official_member_ids where label = 'cohort-29' and pub_id = 'seed-student-a'),
  'a graduate keeps a cohort-targeted membership'
);

-- 졸업으로 빠진 그룹은 졸업 전환 알림 하나가 대신 알린다(§5.9).
select results_eq(
  $$select notification.kind from public.notifications as notification
    join public.profiles as profile on profile.id = notification.recipient_profile_id
    where profile.pub_id = 'seed-student-a'
      and notification.kind in ('official_group_left', 'profile_graduated')$$,
  $$values ('profile_graduated'::public.notification_kind)$$,
  'graduating sends the graduation notification instead of a group-left notification'
);

-- 졸업이 아닌 변경으로 여러 그룹에서 빠지면 알림 하나로 묶는다. seed-student-b(28기 재학생)는
-- 재학생 대상 그룹 두 곳에 있다. 뒤의 테스트가 이 학생을 세므로 확인한 뒤 되돌린다.
create temporary table student_b_before on commit drop as
select * from public.profiles where pub_id = 'seed-student-b';

update public.profiles
set type = 'teacher', student_number = null, class_no = null, cohort = null, gender = null,
  academic_track = null, dorm_room = null
where pub_id = 'seed-student-b';

select is(
  (select count(*) from public.notifications as notification
   join public.profiles as profile on profile.id = notification.recipient_profile_id
   where profile.pub_id = 'seed-student-b' and notification.kind = 'official_group_left'),
  2::bigint,
  'one change that leaves several groups still sends one notification'
);

update public.profiles as profile
set type = before.type, student_number = before.student_number, class_no = before.class_no,
  cohort = before.cohort, gender = before.gender, academic_track = before.academic_track,
  dorm_room = before.dorm_room
from student_b_before as before
where profile.id = before.id;

-- 소유자는 대상 밖이어도 남는다(kim-admin은 30기다).
select ok(
  exists (
    select 1 from official_member_ids
    where label = 'cohort-29' and pub_id = 'kim-admin' and role = 'owner'
  ),
  'the owner stays outside the target'
);

-- 가입 대상은 앱 관리자만 바꾼다. 그룹 관리자 역할로는 안 된다.
update public.group_memberships
set role = 'admin'
where group_id = (select group_id from official_targets where label = 'everyone')
  and profile_id = (select id from public.profiles where pub_id = 'jung-teacher');

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000099', true);
set local role authenticated;

select throws_ok(
  $$select * from public.update_official_group_eligibility(
    (select group_id from official_targets where label = 'everyone'), 'cohorts', null, array[29]::smallint[]
  )$$,
  '42501',
  null,
  'a group admin who is not an app admin cannot change the target'
);

select is(
  (select count(*) from public.groups
   where id = (select group_id from official_targets where label = 'cohort-29')),
  0::bigint,
  'a profile outside the target cannot read the official group'
);

select is(
  (select count(*) from public.get_group_link_preview(
    (select slug from public.groups as group_record
     join official_targets as target on target.group_id = group_record.id
     where target.label = 'cohort-29')
  )),
  0::bigint,
  'the link preview reveals nothing about an official group outside the target'
);

reset role;

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000098', true);
set local role authenticated;

select is(
  (select count(*) from public.groups as group_record
   join official_targets as target on target.group_id = group_record.id),
  5::bigint,
  'an app admin reads every official group'
);

select results_eq(
  $$select added_count, removed_count from public.preview_official_group_eligibility(
    (select group_id from official_targets where label = 'cohort-29'),
    'cohorts', null, array[30]::smallint[]
  )$$,
  $$values (0::bigint, 1::bigint)$$,
  'the preview counts additions and removals without changing anything'
);

select ok(
  exists (select 1 from official_member_ids where label = 'cohort-29' and pub_id = 'seed-student-a'),
  'the preview leaves memberships unchanged'
);

select results_eq(
  $$select added_count, removed_count from public.update_official_group_eligibility(
    (select group_id from official_targets where label = 'cohort-29'),
    'cohorts', null, array[30]::smallint[]
  )$$,
  $$values (0::bigint, 1::bigint)$$,
  'changing the target reports what it synchronised'
);

select set_eq(
  $$select pub_id from official_member_ids where label = 'cohort-29'$$,
  array['kim-admin'],
  'changing the target removes profiles outside it'
);

select results_eq(
  $$select added_count, removed_count from public.update_official_group_eligibility(
    (select group_id from official_targets where label = 'cohort-29'),
    'profile_types', array['teacher']::public.profile_type[], null
  )$$,
  $$values (1::bigint, 0::bigint)$$,
  'widening the target adds profiles inside it'
);

reset role;

update public.group_memberships
set role = 'admin'
where group_id = (select group_id from official_targets where label = 'cohort-29')
  and profile_id = (select id from public.profiles where pub_id = 'jung-teacher');

-- 앱 관리자는 대상과 관계없이 모든 공식 그룹에 남는다(ADR-0004). 대상 밖 이전 소유자가 빠지는 것을
-- 보려고 kim-admin을 잠시 앱 관리자에서 내리고, 소유권 이전 전에 같은 트랜잭션에서 그대로 쓴다.
update public.profiles set role = 'member' where pub_id = 'kim-admin';

insert into official_targets
select 'teacher-membership', membership.id
from public.group_memberships as membership
join public.profiles as profile on profile.id = membership.profile_id
where membership.group_id = (select group_id from official_targets where label = 'cohort-29')
  and profile.pub_id = 'jung-teacher';

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000098', true);
set local role authenticated;

select lives_ok(
  $$select public.transfer_group_ownership(
    (select group_id from official_targets where label = 'cohort-29'),
    (select group_id from official_targets where label = 'teacher-membership')
  )$$,
  'the owner outside the target hands ownership to a member inside it'
);

select set_eq(
  $$select pub_id || ':' || role from official_member_ids where label = 'cohort-29'$$,
  array['jung-teacher:owner'],
  'the former owner leaves once they are no longer the owner'
);

reset role;
update public.profiles set role = 'admin' where pub_id = 'kim-admin';
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000098', true);
set local role authenticated;

select throws_ok(
  $$select * from public.update_official_group_eligibility(
    (select group_id from official_targets where label = 'cohort-29'),
    'cohorts', null, array[]::smallint[]
  )$$,
  '22023',
  null,
  'a cohort target needs at least one cohort'
);

select throws_ok(
  $$select * from public.update_official_group_eligibility(
    (select id from public.groups where slug = 'makers-lab'),
    'everyone', null, null
  )$$,
  '55000',
  null,
  'an unofficial group has no target'
);

select throws_ok(
  $$select * from public.create_group(
    p_kind => 'official', p_name => '대상 종류 없음',
    p_eligible_profile_types => array['teacher']::public.profile_type[]
  )$$,
  '22023',
  null,
  'profile types without a target kind are rejected instead of defaulting to students'
);

-- 대상에서 빠졌다 다시 들어오면 자동 가입 알림을 다시 보낸다. seed-student-a(29기 졸업생)는 만들 때
-- 한 번 가입하고, 30기 대상 변경으로 빠졌다가 지금 29기 대상으로 다시 들어온다.
select lives_ok(
  $$select * from public.update_official_group_eligibility(
    (select group_id from official_targets where label = 'cohort-29'),
    'cohorts', null, array[29]::smallint[]
  )$$,
  'the target widens back to cohort 29'
);

reset role;

select is(
  (select count(*) from public.notifications as notification
   join public.profiles as profile on profile.id = notification.recipient_profile_id
   where profile.pub_id = 'seed-student-a'
     and notification.kind = 'official_group_joined'
     and notification.group_id = (select group_id from official_targets where label = 'cohort-29')),
  2::bigint,
  'rejoining a group sends a new join notification'
);

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000099', true);
set local role authenticated;

select is_empty(
  $$delete from public.group_memberships
    where group_id = (select group_id from official_targets where label = 'everyone')
      and profile_id = private.current_profile_id()
    returning 1$$,
  'nobody leaves an official group'
);

select * from finish();
rollback;

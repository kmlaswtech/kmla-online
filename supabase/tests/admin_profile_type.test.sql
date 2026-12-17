begin;

create extension if not exists pgtap with schema extensions;
select plan(15);

-- 김관리(…098)가 앱 관리자다.
insert into public.profiles (
  pub_id, name, type, student_number, cohort, class_no, dorm_room, department, status
)
values
  ('type-student', '재학 30기', 'student', '250030', 30, 1, 101, '방송부', 'accepted'),
  ('type-alumni', '졸업 29기', 'alumni', '240029', 29, null, null, null, 'accepted'),
  ('type-nonum', '학번 없는 졸업생', 'alumni', null, 29, null, null, null, 'accepted'),
  ('type-pending', '대기 30기', 'student', '250031', 30, null, null, null, 'pending');
insert into public.profiles (pub_id, name, type, status)
values ('type-teacher', '교사', 'teacher', 'accepted');

create function pg_temp.profile_id(p_pub_id text) returns bigint
language sql as $$ select id from public.profiles where pub_id = p_pub_id $$;
grant execute on function pg_temp.profile_id(text) to authenticated;

create function pg_temp.act_as_admin(password_age interval) returns void
language sql as $$
  select set_config(
    'request.jwt.claims',
    jsonb_build_object(
      'sub', '10000000-0000-0000-0000-000000000098',
      'amr', jsonb_build_array(jsonb_build_object(
        'method', 'password', 'timestamp', extract(epoch from now() - password_age)
      ))
    )::text,
    true
  );
$$;
grant execute on function pg_temp.act_as_admin(interval) to authenticated;

-- 재학생 대상과 졸업생 대상 공식 그룹이 있어야 유형을 바꿀 때 들고 나는 멤버십이 생긴다. 이때 그룹마다
-- 가입·제외 알림이 가지 않는다(관리자 전환은 졸업 전환 알림 하나, 되돌리기는 알림 없음).
select pg_temp.act_as_admin(interval '0 minutes');
set local role authenticated;
select public.create_group(
  p_kind => 'official', p_name => '유형 재학생 공식', p_eligibility => 'profile_types',
  p_eligible_profile_types => array['student']::public.profile_type[]
);
select public.create_group(
  p_kind => 'official', p_name => '유형 졸업생 공식', p_eligibility => 'profile_types',
  p_eligible_profile_types => array['alumni']::public.profile_type[]
);
reset role;
delete from public.notifications
where recipient_profile_id in (
  select id from public.profiles where pub_id like 'type-%'
);

select ok(
  not has_function_privilege('anon', 'public.admin_set_profile_type(bigint, public.profile_type, text)', 'EXECUTE'),
  'anonymous users cannot change profile types'
);

-- 권한
select set_config('request.jwt.claims', '{"sub":"10000000-0000-0000-0000-000000000100"}', true);
set local role authenticated;
select throws_ok(
  $$select public.admin_set_profile_type(pg_temp.profile_id('type-student'), 'alumni')$$,
  '42501', 'app administrator required',
  'a non-admin cannot change a profile type'
);
select pg_temp.act_as_admin(interval '6 minutes');
select throws_ok(
  $$select public.admin_set_profile_type(pg_temp.profile_id('type-student'), 'alumni')$$,
  '42501', 'recent password authentication required',
  'changing a profile type requires recent password authentication'
);

-- 대상과 입력 검증
select pg_temp.act_as_admin(interval '0 minutes');
select throws_ok(
  $$select public.admin_set_profile_type(pg_temp.profile_id('type-teacher'), 'alumni')$$,
  '22023', 'only students and alumni can change type',
  'a teacher cannot be converted'
);
select throws_ok(
  $$select public.admin_set_profile_type(pg_temp.profile_id('type-student'), 'teacher')$$,
  '22023', 'only students and alumni can change type',
  'nobody can be converted into a teacher'
);
-- NULL은 두 검사를 모두 NULL로 지나가 else 갈래에서 재학생이 된다.
select throws_ok(
  $$select public.admin_set_profile_type(pg_temp.profile_id('type-alumni'), null)$$,
  '22023', 'only students and alumni can change type',
  'a missing type is rejected instead of returning an alumnus to student'
);
select throws_ok(
  $$select public.admin_set_profile_type(pg_temp.profile_id('type-student'), 'student')$$,
  '22023', 'profile type unchanged',
  'the type must actually change'
);
select throws_ok(
  $$select public.admin_set_profile_type(pg_temp.profile_id('type-pending'), 'alumni')$$,
  '22023', 'accepted profile required',
  'only accepted profiles can be converted'
);
select throws_ok(
  $$select public.admin_set_profile_type(pg_temp.profile_id('type-nonum'), 'student')$$,
  '22023', 'student number required',
  'returning an alumnus to student needs a student number'
);

-- 재학생 → 졸업생
select lives_ok(
  $$select public.admin_set_profile_type(pg_temp.profile_id('type-student'), 'alumni')$$,
  'an admin graduates a student'
);
reset role;
select ok(
  (
    select type = 'alumni' and class_no is null and dorm_room is null and department is null
      and student_number = '250030' and cohort = 30
    from public.profiles
    where pub_id = 'type-student'
  ),
  'an admin graduation clears the same fields as the yearly graduation'
);
select is(
  (
    select array_agg(notification.kind)
    from public.notifications as notification
    where notification.recipient_profile_id = pg_temp.profile_id('type-student')
      and notification.kind in ('profile_graduated', 'official_group_left', 'official_group_joined')
  ),
  array['profile_graduated']::public.notification_kind[],
  'an admin graduation sends only the graduation notification, not group join or leave notices'
);

-- 졸업생 → 재학생
set local role authenticated;
select lives_ok(
  $$select public.admin_set_profile_type(pg_temp.profile_id('type-nonum'), 'student', ' 240099 ')$$,
  'an admin returns an alumnus to student with a student number'
);
select lives_ok(
  $$select public.admin_set_profile_type(pg_temp.profile_id('type-alumni'), 'student')$$,
  'an existing student number is reused'
);
reset role;
select results_eq(
  $$
    select pub_id, type, student_number,
      (
        select count(*)
        from public.notifications as notification
        where notification.recipient_profile_id = profile.id
          and notification.kind in ('profile_graduated', 'official_group_left', 'official_group_joined')
      )
    from public.profiles as profile
    where pub_id in ('type-alumni', 'type-nonum')
    order by pub_id
  $$,
  $$
    values
      ('type-alumni', 'student'::public.profile_type, '240029', 0::bigint),
      ('type-nonum', 'student'::public.profile_type, '240099', 0::bigint)
  $$,
  'returning to student keeps or stores the student number without any notification'
);

select * from finish();
rollback;

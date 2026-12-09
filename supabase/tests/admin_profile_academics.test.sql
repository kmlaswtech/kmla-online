begin;

create extension if not exists pgtap with schema extensions;
select plan(22);

-- 김관리(…098)가 앱 관리자다. 학년도 경계가 테스트 날짜에 묶이지 않도록 기수는 지금 신입 기수에서 잡는다.
select set_config(
  'test.freshman', private.school_year_freshman_cohort((now() at time zone 'Asia/Seoul')::date)::text, true
);
create function pg_temp.freshman() returns integer
language sql as $$ select current_setting('test.freshman')::integer $$;
grant execute on function pg_temp.freshman() to authenticated;

insert into public.profiles (pub_id, name, type, student_number, cohort, status)
values
  ('acad-student', '재학생', 'student', '250030', pg_temp.freshman(), 'accepted'),
  ('acad-alumni', '졸업생', 'alumni', '240029', pg_temp.freshman() - 3, 'accepted'),
  ('acad-other', '다른 재학생', 'student', '250031', pg_temp.freshman(), 'accepted'),
  -- 잘못 졸업 처리돼 관리자가 재학생으로 되돌린 사람. 다음 졸업 전환까지 졸업한 기수의 재학생이다.
  ('acad-reverted', '되돌린 재학생', 'student', '250033', pg_temp.freshman() - 3, 'accepted'),
  ('acad-pending', '대기', 'student', '250032', pg_temp.freshman(), 'pending');
insert into public.profiles (pub_id, name, type, status)
values ('acad-teacher', '교사', 'teacher', 'accepted');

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

-- 기수 대상 공식 그룹이 있어야 기수를 고칠 때 멤버십이 따라오는지 볼 수 있다.
select pg_temp.act_as_admin(interval '0 minutes');
set local role authenticated;
select public.create_group(
  p_kind => 'official', p_name => '학적 바뀐 기수 공식', p_eligibility => 'cohorts',
  p_eligible_cohorts => array[(pg_temp.freshman() - 2)::smallint]
);
reset role;

select ok(
  not has_function_privilege('anon', 'public.admin_get_profile_academics(bigint)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.admin_set_profile_academics(bigint, smallint, boolean, text)', 'EXECUTE'),
  'anonymous users cannot read or change school records'
);

-- 권한
select set_config('request.jwt.claims', '{"sub":"10000000-0000-0000-0000-000000000100"}', true);
set local role authenticated;
select throws_ok(
  $$select * from public.admin_get_profile_academics(pg_temp.profile_id('acad-student'))$$,
  '42501', 'app administrator required',
  'a non-admin cannot read a student number'
);
select throws_ok(
  $$select public.admin_set_profile_academics(pg_temp.profile_id('acad-student'), 30::smallint, false, '250030')$$,
  '42501', 'app administrator required',
  'a non-admin cannot change school records'
);
select pg_temp.act_as_admin(interval '6 minutes');
select results_eq(
  $$select cohort::integer, is_returning_student, student_number from public.admin_get_profile_academics(pg_temp.profile_id('acad-student'))$$,
  $$values (pg_temp.freshman(), false, '250030')$$,
  'reading school records needs no password check'
);
select throws_ok(
  $$select public.admin_set_profile_academics(pg_temp.profile_id('acad-student'), pg_temp.freshman()::smallint, false, '250030')$$,
  '42501', 'recent password authentication required',
  'changing school records requires recent password authentication'
);

-- 대상과 입력 검증
select pg_temp.act_as_admin(interval '0 minutes');
select throws_ok(
  $$select * from public.admin_get_profile_academics(pg_temp.profile_id('acad-teacher'))$$,
  '22023', 'student or alumni profile required',
  'a teacher has no school records to read'
);
select throws_ok(
  $$select public.admin_set_profile_academics(pg_temp.profile_id('acad-teacher'), 30::smallint, false, null)$$,
  '22023', 'student or alumni profile required',
  'a teacher cannot be given school records'
);
select throws_ok(
  $$select public.admin_set_profile_academics(pg_temp.profile_id('acad-pending'), pg_temp.freshman()::smallint, false, '250032')$$,
  '22023', 'student or alumni profile required',
  'only accepted profiles can be changed'
);
select throws_ok(
  $$select public.admin_set_profile_academics(pg_temp.profile_id('acad-student'), pg_temp.freshman()::smallint, false, '  ')$$,
  '22023', 'student number required',
  'a student keeps a student number'
);
select throws_ok(
  $$select public.admin_set_profile_academics(pg_temp.profile_id('acad-student'), pg_temp.freshman()::smallint, null, '250030')$$,
  '22023', 'invalid school record',
  'the returning flag is required'
);
select throws_ok(
  $$select public.admin_set_profile_academics(pg_temp.profile_id('acad-student'), pg_temp.freshman()::smallint, false, '12345')$$,
  '23514', null,
  'a student number must have six digits'
);
select throws_ok(
  $$select public.admin_set_profile_academics(pg_temp.profile_id('acad-student'), pg_temp.freshman()::smallint, false, '250031')$$,
  '23505', null,
  'a student number already in use is rejected'
);
-- 일반 재학생은 신입 기수 - 2까지 재학 중이다. 그보다 앞선 기수는 졸업한 기수다.
select throws_ok(
  $$select public.admin_set_profile_academics(pg_temp.profile_id('acad-student'), (pg_temp.freshman() - 3)::smallint, false, '250030')$$,
  '22023', 'cohort already graduated',
  'a student cannot be moved into a graduated cohort'
);

select lives_ok(
  $$select public.admin_set_profile_academics(pg_temp.profile_id('acad-reverted'), (pg_temp.freshman() - 3)::smallint, false, '250034')$$,
  'a student left in a graduated cohort can still have the student number fixed'
);

-- 재학생: 복학생은 다음 기수와 함께 졸업하므로 한 기수 앞까지 재학생이다.
select lives_ok(
  $$select public.admin_set_profile_academics(pg_temp.profile_id('acad-student'), (pg_temp.freshman() - 3)::smallint, true, ' 250099 ')$$,
  'an admin moves a student to a returning cohort and fixes the student number'
);
reset role;
select results_eq(
  $$select type, cohort::integer, is_returning_student, student_number from public.profiles where pub_id = 'acad-student'$$,
  $$values ('student'::public.profile_type, pg_temp.freshman() - 3, true, '250099')$$,
  'the new school records are stored as given, without changing the type'
);
select ok(
  exists (
    select 1
    from public.group_memberships as membership
    join public.groups as official on official.id = membership.group_id
    where official.name = '학적 바뀐 기수 공식'
      and membership.profile_id = pg_temp.profile_id('acad-student')
  ),
  'a returning student joins the official group of the cohort they graduate with'
);
set local role authenticated;
select throws_ok(
  $$select public.admin_set_profile_academics(pg_temp.profile_id('acad-student'), (pg_temp.freshman() - 3)::smallint, false, '250099')$$,
  '22023', 'cohort already graduated',
  'turning the returning flag off cannot leave a student in a graduated cohort'
);

-- 졸업생: 학번은 선택이고, 재학 중인 기수도 막지 않는다.
select lives_ok(
  $$select public.admin_set_profile_academics(pg_temp.profile_id('acad-alumni'), pg_temp.freshman()::smallint, false, '')$$,
  'an alumnus can be moved to an enrolled cohort and drop the student number'
);
select results_eq(
  $$select cohort::integer, is_returning_student, student_number from public.admin_get_profile_academics(pg_temp.profile_id('acad-alumni'))$$,
  $$values (pg_temp.freshman(), false, null::text)$$,
  'an alumnus may have no student number'
);
reset role;
-- 알림은 새로 만들지 않는다. 기수 그룹을 들고 나는 일은 본인이 복학생 여부를 바꿀 때처럼 알린다.
select results_eq(
  $$
    select notification.kind
    from public.notifications as notification
    where notification.recipient_profile_id in (pg_temp.profile_id('acad-student'), pg_temp.profile_id('acad-alumni'))
      and notification.kind in ('official_group_left', 'official_group_joined', 'profile_graduated')
  $$,
  $$values ('official_group_joined'::public.notification_kind)$$,
  'correcting school records only sends the usual official group notice'
);
select is(
  (select type from public.profiles where pub_id = 'acad-alumni'),
  'alumni'::public.profile_type,
  'correcting school records never changes the type'
);

select * from finish();
rollback;

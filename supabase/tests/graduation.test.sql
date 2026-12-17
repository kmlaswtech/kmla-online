begin;

create extension if not exists pgtap with schema extensions;
select plan(16);

-- 2027-03-01 기준 신입 기수는 32기다. 일반 재학생은 29기 이하, 복학생은 28.5기 이하가 졸업한다.
insert into public.profiles (
  pub_id, name, type, student_number, cohort, gender, academic_track, birthday,
  phone_number, class_no, dorm_room, department, is_returning_student, status
)
values
  ('grad-29', '졸업 29기', 'student', '240029', 29, 'female', 'domestic', '2008-01-02', '01012345678', 3, 501, '학생회', false, 'accepted'),
  ('grad-27', '밀린 27기', 'student', '220027', 27, 'male', 'domestic', null, null, null, null, null, false, 'accepted'),
  ('grad-ret28', '복학 28기', 'student', '230028', 28, 'female', 'international', null, null, 2, 302, null, true, 'accepted'),
  ('grad-pending', '대기 29기', 'student', '240030', 29, 'male', 'domestic', null, null, null, null, null, false, 'pending'),
  ('stay-30', '재학 30기', 'student', '250030', 30, 'female', 'domestic', null, null, 1, 101, '방송부', false, 'accepted'),
  ('stay-ret29', '복학 29기', 'student', '240031', 29, 'male', 'domestic', null, null, null, null, null, true, 'accepted');

insert into public.profiles (pub_id, name, type, student_number, cohort, status, deleted_at)
values ('grad-withdrawn', '탈퇴 29기', 'student', '240032', 29, 'withdrawn', now());

-- 재학생만 들어가는 공식 그룹. 졸업하면 빠지지만 그룹별 알림 대신 졸업 전환 알림 하나만 간다.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000098', true);
set local role authenticated;
select set_config('test.student_group', created.group_id::text, true)
from public.create_group(
  p_kind => 'official',
  p_name => '재학생 공식',
  p_eligibility => 'profile_types',
  p_eligible_profile_types => array['student']::public.profile_type[]
) as created;
reset role;
select set_config('request.jwt.claim.sub', '', true);

create temporary table students_before as
select id from public.profiles where type = 'student';

-- 2월 28일에는 시드의 오래된 기수만 따라잡고, 이 테스트의 29기는 아직 재학생이다.
select private.graduate_students('2027-02-28');
select is(
  (select type from public.profiles where pub_id = 'grad-29'),
  'student'::public.profile_type,
  'the graduating cohort is still enrolled on the last day of February'
);

truncate students_before;
insert into students_before select id from public.profiles where type = 'student';
select set_config('test.graduated', private.graduate_students('2027-03-01')::text, true);
select is(
  current_setting('test.graduated')::bigint,
  (
    select count(*)
    from students_before
    join public.profiles using (id)
    where type = 'alumni'
  ),
  'the function returns how many profiles it graduated'
);

select is(
  (
    select array_agg(pub_id order by pub_id)
    from public.profiles
    where pub_id like 'grad-%' and type = 'alumni'
  ),
  array['grad-27', 'grad-29', 'grad-pending', 'grad-ret28'],
  'the graduating cohort, older stragglers, returning seniors, and pending applicants become alumni'
);
select is(
  (
    select array_agg(pub_id order by pub_id)
    from public.profiles
    where pub_id like 'stay-%' and type = 'student'
  ),
  array['stay-30', 'stay-ret29'],
  'enrolled cohorts and a returning student living with cohort 30 stay students'
);
select is(
  (select type from public.profiles where pub_id = 'grad-withdrawn'),
  'student'::public.profile_type,
  'withdrawn profiles are left alone'
);

select ok(
  (
    select class_no is null and dorm_room is null and department is null
    from public.profiles
    where pub_id = 'grad-29'
  ),
  'graduation clears the class, dorm room, and department'
);
select ok(
  (
    select student_number = '240029' and cohort = 29 and gender = 'female'
      and academic_track = 'domestic' and birthday = '2008-01-02'
      and phone_number = '01012345678' and not is_returning_student
    from public.profiles
    where pub_id = 'grad-29'
  ),
  'graduation keeps the rest of the school profile'
);
select ok(
  (select is_returning_student from public.profiles where pub_id = 'grad-ret28'),
  'a returning student stays returning after graduating'
);

select ok(
  not exists (
    select 1
    from public.group_memberships as membership
    join public.profiles as profile on profile.id = membership.profile_id
    where profile.pub_id = 'grad-29'
      and membership.group_id = current_setting('test.student_group')::uuid
  ),
  'graduates leave student-only official groups'
);
select results_eq(
  $$
    select notification.kind, notification.category, notification.actor_identity,
      notification.title, notification.target_profile_id = profile.id
    from public.notifications as notification
    join public.profiles as profile on profile.id = notification.recipient_profile_id
    where profile.pub_id = 'grad-29'
      and notification.kind in ('profile_graduated', 'official_group_left')
  $$,
  $$
    values (
      'profile_graduated'::public.notification_kind,
      'account'::public.notification_category,
      'system'::public.notification_actor_identity,
      '졸업생으로 전환되었습니다.',
      true
    )
  $$,
  'an accepted graduate gets one graduation notification, opening their profile, instead of a group-left notice'
);
select is(
  (
    select count(*)
    from public.notifications as notification
    join public.profiles as profile on profile.id = notification.recipient_profile_id
    where profile.pub_id = 'grad-pending'
      and notification.kind in ('profile_graduated', 'official_group_left')
  ),
  0::bigint,
  'a pending applicant who graduates is not notified'
);

-- Push: 계정 알림 Push를 꺼도 졸업 전환 알림은 간다.
insert into public.notification_preferences (profile_id, account_push_enabled)
select id, false from public.profiles where pub_id = 'grad-29';
select ok(
  (
    select private.notification_push_allowed(notification, now() - interval '1 day', null)
    from public.notifications as notification
    join public.profiles as profile on profile.id = notification.recipient_profile_id
    where profile.pub_id = 'grad-29' and notification.kind = 'profile_graduated'
  ),
  'the graduation Push goes out even with account Push turned off'
);
select results_eq(
  $$
    select push.title, push.body
    from public.notifications as notification
    join public.profiles as profile on profile.id = notification.recipient_profile_id
    cross join lateral private.notification_push_content(notification.id) as push
    where profile.pub_id = 'grad-29' and notification.kind = 'profile_graduated'
  $$,
  $$ values ('KMLA Online', '졸업생으로 전환되었습니다.') $$,
  'the graduation Push reads as a system notice'
);

-- 가입: 졸업한 기수로는 재학생 신청을 받지 않는다. 가입 때는 복학생 여부를 받지 않으므로 재학 중인
-- 가장 오래된 기수보다 한 기수 앞(복학생일 수 있는 기수)까지는 받는다. 날짜가 지나도 깨지지 않도록
-- 오늘(KST)의 신입 기수로 센다.
select set_config('test.terms_version', private.current_terms_version()::text, true);
select set_config(
  'test.freshman',
  private.school_year_freshman_cohort((now() at time zone 'Asia/Seoul')::date)::text,
  true
);
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
)
values (
  '00000000-0000-0000-0000-000000000000', '20000000-0000-0000-0000-000000000031',
  'authenticated', 'authenticated', 'graduation-signup@kmla.hs.kr', '', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now()
);
select set_config('request.jwt.claim.sub', '20000000-0000-0000-0000-000000000031', true);
set local role authenticated;
select throws_ok(
  $$select public.submit_my_profile(
      p_name => '졸업한 기수', p_type => 'student', p_student_number => '209001',
      p_cohort => (current_setting('test.freshman')::integer - 4)::smallint,
      p_terms_version => current_setting('test.terms_version')::date
    )$$,
  '22023', 'graduated cohort cannot apply as student',
  'a graduated cohort cannot apply as a student'
);
select lives_ok(
  $$select public.submit_my_profile(
      p_name => '복학생일 수 있는 기수', p_type => 'student', p_student_number => '209001',
      p_cohort => (current_setting('test.freshman')::integer - 3)::smallint,
      p_terms_version => current_setting('test.terms_version')::date
    )$$,
  'the cohort a returning senior belongs to can still apply as a student'
);
reset role;
update public.profiles
set status = 'draft'
where auth_user_id = '20000000-0000-0000-0000-000000000031';
set local role authenticated;
select lives_ok(
  $$select public.submit_my_profile(
      p_name => '졸업생 신청', p_type => 'alumni',
      p_cohort => (current_setting('test.freshman')::integer - 4)::smallint,
      p_terms_version => current_setting('test.terms_version')::date
    )$$,
  'a graduated cohort applies as alumni'
);
reset role;

select * from finish();
rollback;

-- 복학생 여부는 졸업해도 유지된다. 졸업생도 프로필 편집에서 저장하고 고칠 수 있고, 교사는 늘 아니다.
begin;

create extension if not exists pgtap with schema extensions;
select plan(8);

-- seed 29기 학생 하나를 복학생으로 만들어 졸업시킨다. 졸업생에게는 반·기숙사 방이 없다.
update public.profiles
set type = 'alumni', class_no = null, dorm_room = null, is_returning_student = true
where auth_user_id = '10000000-0000-0000-0000-000000000001';

-- 앱 관리자로 30기 공식 그룹을 만든다. 29기 복학생은 30기와 함께 졸업했다.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000098', true);
set local role authenticated;
select set_config(
  'test.cohort_30_group',
  (
    select created.group_id::text
    from public.create_group(
      p_kind => 'official',
      p_name => '30기 공식',
      p_eligibility => 'cohorts',
      p_eligible_cohorts => array[30]::smallint[]
    ) as created
  ),
  true
);
reset role;

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;

select lives_ok(
  $$select public.update_my_profile(
      p_name => '홍길동',
      p_cohort => 29::smallint,
      p_is_returning_student => true
    )$$,
  'an alumnus can save the profile as a returning student'
);

select is(
  (select is_returning_student from public.get_my_profile()),
  true,
  'a graduated returning student keeps the returning-student flag'
);

reset role;
select ok(
  exists (
    select 1
    from public.group_memberships as membership
    join public.profiles as profile on profile.id = membership.profile_id
    where membership.group_id = current_setting('test.cohort_30_group')::uuid
      and profile.auth_user_id = '10000000-0000-0000-0000-000000000001'
  ),
  'saving the profile keeps the graduated returning student in the cohort they graduated with'
);

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;
select public.update_my_profile(
  p_name => '홍길동',
  p_cohort => 29::smallint,
  p_is_returning_student => false
);
select is(
  (select is_returning_student from public.get_my_profile()),
  false,
  'an alumnus can clear the returning-student flag'
);

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000099', true);
select public.update_my_profile(
  p_name => '정교사',
  p_is_returning_student => true
);
select is(
  (select is_returning_student from public.get_my_profile()),
  false,
  'teachers are never returning students'
);

reset role;

-- 피드 관련 기수(FEED_ALGORITHM §2.3). 30기가 졸업한 뒤의 해를 만든다. 29기 재학생은 없고,
-- 30기 재학생은 남은 복학생(여기서는 kim-admin)뿐이다.
update public.profiles
set type = 'alumni', class_no = null, dorm_room = null
where auth_user_id = '10000000-0000-0000-0000-000000000100';
update public.profiles
set is_returning_student = true
where auth_user_id = '10000000-0000-0000-0000-000000000001';

select is(
  private.feed_profile_cohorts(
    (select id from public.profiles where auth_user_id = '10000000-0000-0000-0000-000000000001')
  ),
  array[30]::smallint[],
  'a graduated returning student shares the cohort they graduated with while its students remain'
);

select is(
  private.feed_profile_cohorts(
    (select id from public.profiles where auth_user_id = '10000000-0000-0000-0000-000000000100')
  ),
  '{}'::smallint[],
  'a regular alumnus does not widen to the next cohort'
);

update public.profiles
set type = 'alumni', class_no = null, dorm_room = null
where pub_id = 'kim-admin';

select is(
  private.feed_profile_cohorts(
    (select id from public.profiles where auth_user_id = '10000000-0000-0000-0000-000000000001')
  ),
  '{}'::smallint[],
  'once the graduating cohort has no students left the returning alumnus has no related cohort'
);

select * from finish();
rollback;

-- 비공식 그룹 공개 여부·가입 방식·공개 대상과 알림 기본값(기능 명세 §7.1, §7.4, §7.5, §7.14).
begin;

create extension if not exists pgtap with schema extensions;
select plan(34);

create temporary table visibility_groups (
  label text primary key,
  group_id uuid not null,
  slug text not null
) on commit drop;
grant all on visibility_groups to authenticated;

-- 학생(auth …0001)이 그룹을 만든다.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;

select throws_ok(
  $$select * from public.create_group(
    p_kind => 'unofficial', p_name => '비공개 자유', p_visibility => 'private', p_join_method => 'open'
  )$$,
  '22023',
  null,
  'a private group cannot use free joining'
);

select throws_ok(
  $$select * from public.create_group(
    p_kind => 'unofficial', p_name => '대상 없음', p_visibility => 'public', p_join_method => 'open',
    p_audience_profile_types => array[]::public.profile_type[]
  )$$,
  '22023',
  null,
  'a public group needs at least one audience type'
);

select throws_ok(
  $$select * from public.create_group(
    p_kind => 'unofficial', p_name => '비공개 주소', p_slug => 'secret-room',
    p_visibility => 'private', p_join_method => 'approval'
  )$$,
  '22023',
  null,
  'a private group cannot use a custom address'
);

select throws_ok(
  $$select * from public.create_group(
    p_kind => 'unofficial', p_name => '대상 있는 공식 아님', p_visibility => 'public',
    p_join_method => 'open', p_audience_profile_types => array['student']::public.profile_type[],
    p_eligibility => 'everyone'
  )$$,
  '22023',
  null,
  'an unofficial group has no target'
);

insert into visibility_groups
select 'students-open', created.group_id, created.slug
from public.create_group(
  p_kind => 'unofficial', p_name => '재학생 공개', p_visibility => 'public', p_join_method => 'open',
  p_audience_profile_types => array['student']::public.profile_type[],
  p_default_notification_level => 'direct'
) as created;

insert into visibility_groups
select 'with-teachers', created.group_id, created.slug
from public.create_group(
  p_kind => 'unofficial', p_name => '교사도 공개', p_visibility => 'public', p_join_method => 'open',
  p_audience_profile_types => array['student', 'teacher']::public.profile_type[]
) as created;

insert into visibility_groups
select 'public-approval', created.group_id, created.slug
from public.create_group(
  p_kind => 'unofficial', p_name => '공개 승인', p_slug => 'open-approval',
  p_visibility => 'public', p_join_method => 'approval',
  p_audience_profile_types => array['student', 'alumni', 'teacher']::public.profile_type[]
) as created;

insert into visibility_groups
select 'private-approval', created.group_id, created.slug
from public.create_group(
  p_kind => 'unofficial', p_name => '비공개 승인', p_visibility => 'private', p_join_method => 'approval'
) as created;

select is(
  (select slug from visibility_groups where label = 'public-approval'),
  'open-approval',
  'a public approval group keeps its custom address'
);

select is(
  (select default_notification_level from public.groups
   where id = (select group_id from visibility_groups where label = 'with-teachers')),
  'all'::public.group_notification_level,
  'the notification default starts at all'
);

reset role;

-- 교사 jung-teacher
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000099', true);
set local role authenticated;

select is(
  (select count(*) from public.groups
   where id = (select group_id from visibility_groups where label = 'students-open')),
  0::bigint,
  'a teacher outside the audience cannot read the public group'
);

select is(
  (select count(*) from public.discover_groups()
   where group_id = (select group_id from visibility_groups where label = 'students-open')),
  0::bigint,
  'discovery hides a group from profiles outside its audience'
);

select results_eq(
  $$select name, audience_allowed, audience_profile_types
    from public.get_group_link_preview((select slug from visibility_groups where label = 'students-open'))$$,
  $$values (null::text, false, array['student']::public.profile_type[])$$,
  'the link preview tells an outside profile only who the group is for'
);

select throws_ok(
  $$insert into public.group_memberships (group_id, profile_id)
    values ((select group_id from visibility_groups where label = 'students-open'), private.current_profile_id())$$,
  '42501',
  null,
  'a teacher outside the audience cannot join'
);

select is(
  (select join_method from public.discover_groups()
   where group_id = (select group_id from visibility_groups where label = 'with-teachers')),
  'open'::public.group_join_method,
  'a teacher inside the audience discovers the group'
);

insert into public.group_memberships (group_id, profile_id)
values ((select group_id from visibility_groups where label = 'with-teachers'), private.current_profile_id());

select is(
  (select notification_level from public.group_memberships
   where group_id = (select group_id from visibility_groups where label = 'with-teachers')
     and profile_id = private.current_profile_id()),
  'all'::public.group_notification_level,
  'a new member starts at the group notification default'
);

select throws_ok(
  $$insert into public.group_memberships (group_id, profile_id)
    values ((select group_id from visibility_groups where label = 'public-approval'), private.current_profile_id())$$,
  '42501',
  null,
  'an approval group cannot be joined directly'
);

select lives_ok(
  $$insert into public.group_join_requests (group_id, profile_id)
    values ((select group_id from visibility_groups where label = 'public-approval'), private.current_profile_id())$$,
  'a profile inside the audience requests to join a public approval group'
);

select is(
  (select name from public.get_group_link_preview((select slug from visibility_groups where label = 'private-approval'))),
  '비공개 승인',
  'a teacher with the address previews a private approval group'
);

select lives_ok(
  $$insert into public.group_join_requests (group_id, profile_id)
    values ((select group_id from visibility_groups where label = 'private-approval'), private.current_profile_id())$$,
  'any accepted profile type requests to join a private group'
);

select is(
  (select count(*) from public.groups
   where id = (select group_id from visibility_groups where label = 'private-approval')),
  0::bigint,
  'a private group stays hidden from non-members'
);

reset role;

-- 졸업생 legacy-member
select set_config('request.jwt.claim.sub', '40000000-0000-0000-0000-000000000001', true);
set local role authenticated;

select is(
  (select count(*) from public.discover_groups()
   where group_id in (select group_id from visibility_groups where label in ('students-open', 'with-teachers'))),
  0::bigint,
  'an alumnus does not discover student-only or student-and-teacher groups'
);

reset role;

-- 소유자가 정책을 바꾼다.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;

select results_eq(
  $$select requester.pub_id
    from public.list_group_join_requests((select group_id from visibility_groups where label = 'private-approval')) as requester$$,
  $$values ('jung-teacher'::text)$$,
  'the owner sees the teacher''s request'
);

select lives_ok(
  $$select public.approve_group_join_request(
    (select group_id from visibility_groups where label = 'private-approval'),
    (select request_id from public.list_group_join_requests((select group_id from visibility_groups where label = 'private-approval')))
  )$$,
  'a teacher''s request can be approved'
);

select throws_ok(
  $$select * from public.update_group_settings(
    p_group_id => (select group_id from visibility_groups where label = 'students-open'),
    p_name => '재학생 공개', p_description => '', p_visibility => 'private', p_join_method => 'approval',
    p_audience_profile_types => null, p_default_notification_level => 'direct',
    p_identity_policy => 'optional_anonymous', p_posting_policy => 'members', p_hide_staff_roles => false
  )$$,
  '55000',
  null,
  'a public group cannot become private'
);

select throws_ok(
  $$select * from public.update_group_settings(
    p_group_id => (select group_id from visibility_groups where label = 'public-approval'),
    p_name => '공개 승인', p_description => '', p_visibility => 'public', p_join_method => 'open',
    p_audience_profile_types => array['student']::public.profile_type[], p_default_notification_level => 'all',
    p_identity_policy => 'optional_anonymous', p_posting_policy => 'members', p_hide_staff_roles => false
  )$$,
  '55000',
  null,
  'pending requests block switching to free joining'
);

select throws_ok(
  $$select * from public.update_group_settings(
    p_group_id => (select group_id from visibility_groups where label = 'students-open'),
    p_name => '재학생 공개', p_description => '', p_visibility => 'public', p_join_method => 'open',
    p_audience_profile_types => array[]::public.profile_type[], p_default_notification_level => 'direct',
    p_identity_policy => 'optional_anonymous', p_posting_policy => 'members', p_hide_staff_roles => false
  )$$,
  '22023',
  null,
  'a public group keeps at least one audience type'
);

-- 승인 가입을 유지한 채 공개하면 요청이 남는다. 대상 밖의 기존 요청도 남는다.
insert into visibility_groups
select 'private-to-public', created.group_id, created.slug
from public.create_group(
  p_kind => 'unofficial', p_name => '공개 전환', p_visibility => 'private', p_join_method => 'approval'
) as created;

reset role;

insert into public.group_join_requests (group_id, profile_id)
values (
  (select group_id from visibility_groups where label = 'private-to-public'),
  (select id from public.profiles where pub_id = 'jung-teacher')
);

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;

select results_eq(
  $$select visibility, join_method, audience_profile_types
    from public.update_group_settings(
      p_group_id => (select group_id from visibility_groups where label = 'private-to-public'),
      p_name => '공개 전환', p_description => '', p_visibility => 'public', p_join_method => 'approval',
      p_audience_profile_types => array['alumni', 'student']::public.profile_type[],
      p_default_notification_level => 'all',
      p_identity_policy => 'optional_anonymous', p_posting_policy => 'members', p_hide_staff_roles => false
    )$$,
  $$values ('public'::public.group_visibility, 'approval'::public.group_join_method,
    array['student', 'alumni']::public.profile_type[])$$,
  'a private approval group becomes public with a normalised audience'
);

select is(
  (select count(*) from public.list_group_join_requests((select group_id from visibility_groups where label = 'private-to-public'))),
  1::bigint,
  'pending requests survive going public, even from outside the new audience'
);

select results_eq(
  $$select audience_profile_types, default_notification_level
    from public.update_group_settings(
      p_group_id => (select group_id from visibility_groups where label = 'with-teachers'),
      p_name => '교사도 공개', p_description => '', p_visibility => 'public', p_join_method => 'open',
      p_audience_profile_types => array['student']::public.profile_type[],
      p_default_notification_level => 'direct',
      p_identity_policy => 'optional_anonymous', p_posting_policy => 'members', p_hide_staff_roles => false
    )$$,
  $$values (array['student']::public.profile_type[], 'direct'::public.group_notification_level)$$,
  'the owner narrows the audience and lowers the notification default'
);

reset role;

select is(
  (select count(*) from public.group_memberships as membership
   join public.profiles as profile on profile.id = membership.profile_id
   where membership.group_id = (select group_id from visibility_groups where label = 'with-teachers')
     and profile.pub_id = 'jung-teacher'
     and membership.notification_level = 'all'),
  1::bigint,
  'narrowing the audience and the default keeps existing members and their level'
);

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;

select throws_ok(
  $$select * from public.update_group_settings(
    p_group_id => (select id from public.groups where slug = 'school-notices'),
    p_name => '학교 공지', p_description => '', p_visibility => 'public', p_join_method => 'open',
    p_audience_profile_types => array['student']::public.profile_type[], p_default_notification_level => 'all',
    p_identity_policy => 'identified', p_posting_policy => 'staff', p_hide_staff_roles => false
  )$$,
  '42501',
  null,
  'a plain member cannot change official group settings'
);

reset role;

-- 공식 그룹 소유자는 가입 방식을 받지 않는다.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000098', true);
set local role authenticated;

select throws_ok(
  $$select * from public.update_group_settings(
    p_group_id => (select id from public.groups where slug = 'school-notices'),
    p_name => '학교 공지', p_description => '', p_visibility => 'public', p_join_method => 'open',
    p_audience_profile_types => array['student']::public.profile_type[], p_default_notification_level => 'all',
    p_identity_policy => 'identified', p_posting_policy => 'staff', p_hide_staff_roles => false
  )$$,
  '22023',
  null,
  'an official group has no visibility or joining method'
);

select results_eq(
  $$select name, default_notification_level from public.update_group_settings(
    p_group_id => (select id from public.groups where slug = 'school-notices'),
    p_name => '학교 공지', p_description => '', p_visibility => null, p_join_method => null,
    p_audience_profile_types => null, p_default_notification_level => 'direct',
    p_identity_policy => 'identified', p_posting_policy => 'staff', p_hide_staff_roles => false
  )$$,
  $$values ('학교 공지'::text, 'direct'::public.group_notification_level)$$,
  'an official group owner changes the notification default'
);

reset role;

-- 초대 링크는 공개 대상과 무관하게 링크의 허용 유형만 본다.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;

select lives_ok(
  $$select * from public.issue_group_invite(
    (select group_id from visibility_groups where label = 'students-open'), 1,
    array['teacher']::public.profile_type[]
  )$$,
  'an invite can allow a type outside the audience'
);

reset role;

create temporary table issued_invite on commit drop as
select invite.token
from private.group_invites as invite
where invite.group_id = (select group_id from visibility_groups where label = 'students-open');
grant select on issued_invite to authenticated;

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000099', true);
set local role authenticated;

select is(
  public.accept_group_invite((select token from issued_invite)),
  (select slug from visibility_groups where label = 'students-open'),
  'a teacher joins a student-only group through an invite that allows teachers'
);

select is(
  (select notification_level from public.group_memberships
   where group_id = (select group_id from visibility_groups where label = 'students-open')
     and profile_id = private.current_profile_id()),
  'direct'::public.group_notification_level,
  'an invited member also starts at the group notification default'
);

select is(
  (select count(*) from public.groups
   where id = (select group_id from visibility_groups where label = 'students-open')),
  1::bigint,
  'a member outside the audience still reads the group'
);

select * from finish();
rollback;

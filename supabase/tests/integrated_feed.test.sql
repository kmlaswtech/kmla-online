begin;

create extension if not exists pgtap with schema extensions;
select plan(62);

select ok(
  has_function_privilege('authenticated', 'public.list_feed_posts(uuid)', 'execute'),
  'authenticated users can list the integrated feed'
);
select ok(
  not has_function_privilege('anon', 'public.list_feed_posts(uuid)', 'execute'),
  'anonymous users cannot list the integrated feed'
);
select ok(
  not has_table_privilege('authenticated', 'private.feed_sessions', 'select')
    and not has_table_privilege(
      'authenticated', 'private.post_reaction_count_events', 'select'
    ),
  'feed sessions and ranking events are not client-readable'
);
select ok(
  (select relrowsecurity from pg_class where oid = 'private.feed_sessions'::regclass)
    and (select relrowsecurity
      from pg_class where oid = 'private.post_reaction_count_events'::regclass),
  'private feed state has defense-in-depth RLS'
);
select is(
  (
    select pg_get_indexdef(index_class.oid)
    from pg_class as index_class
    join pg_namespace as index_schema on index_schema.oid = index_class.relnamespace
    where index_schema.nspname = 'private'
      and index_class.relname = 'feed_sessions_expiry_idx'
  ),
  'CREATE INDEX feed_sessions_expiry_idx ON private.feed_sessions USING btree (expires_at)',
  'feed expiry cleanup has its required index'
);
select is(
  (
    select pg_get_indexdef(index_class.oid)
    from pg_class as index_class
    join pg_namespace as index_schema on index_schema.oid = index_class.relnamespace
    where index_schema.nspname = 'private'
      and index_class.relname = 'feed_sessions_profile_created_idx'
  ),
  'CREATE INDEX feed_sessions_profile_created_idx ON private.feed_sessions USING btree (profile_id, created_at DESC, id DESC)',
  'per-profile session reuse and eviction have their required index'
);

select is(
  private.feed_rank_time(
    '2026-08-24 11:00:00+00', null, '2026-08-24 12:00:00+00', 1, 1, false, false
  ),
  '2026-08-24 11:12:00+00'::timestamptz,
  'the immutable rank helper applies four and eight minute activity weights'
);
select is(
  private.feed_rank_time(
    '2026-08-24 06:00:00+00', null, '2026-08-24 12:00:00+00', 20, 20, false, false
  ),
  '2026-08-24 06:00:00+00'::timestamptz,
  'activity stops affecting rank at six hours'
);
select is(
  private.feed_rank_time(
    '2026-08-21 11:00:00+00', '2026-08-24 11:30:00+00',
    '2026-08-24 12:00:00+00', 0, 0, false, false
  ),
  '2026-08-24 11:30:00+00'::timestamptz,
  'an effective bump lifts a post that is past the activity window'
);
select is(
  private.feed_rank_time(
    '2026-08-24 11:00:00+00', '2026-08-24 11:30:00+00',
    '2026-08-24 12:00:00+00', 1, 1, false, false
  ),
  '2026-08-24 11:30:00+00'::timestamptz,
  'an effective bump replaces rather than restarts activity ranking'
);
select is(
  private.feed_rank_time(
    '2026-08-24 11:00:00+00', '2026-08-24 11:30:00+00',
    '2026-08-24 12:00:00+00', 20, 20, false, false
  ),
  '2026-08-24 11:33:20+00'::timestamptz,
  'an effective bump never ranks a post below its own activity boost'
);
select is(
  private.feed_rank_time(
    '2026-08-24 11:00:00+00', null, '2026-08-24 12:00:00+00', 0, 0, true, false
  ),
  '2026-08-24 10:00:00+00'::timestamptz,
  'recent cross-timeline posts receive the one hour adjustment'
);
select is(
  private.feed_rank_time(
    '2026-08-24 11:00:00+00', null, '2026-08-24 12:00:00+00', 0, 0, false, true
  ),
  '2026-08-24 10:50:00+00'::timestamptz,
  'recent profile media activities receive the ten minute adjustment'
);

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  confirmation_token, recovery_token, email_change_token_new, email_change,
  phone_change, phone_change_token, email_change_token_current, reauthentication_token,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
)
values
  (
    '00000000-0000-0000-0000-000000000000',
    '10000000-0000-0000-0000-000000000071', 'authenticated', 'authenticated',
    'alumni29@kmla.hs.kr', '', now(), '', '', '', '', '', '', '', '', '{}', '{}', now(), now()
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '10000000-0000-0000-0000-000000000072', 'authenticated', 'authenticated',
    'alumni25@kmla.hs.kr', '', now(), '', '', '', '', '', '', '', '', '{}', '{}', now(), now()
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '10000000-0000-0000-0000-000000000073', 'authenticated', 'authenticated',
    'returning29@kmla.hs.kr', '', now(), '', '', '', '', '', '', '', '', '{}', '{}', now(), now()
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '10000000-0000-0000-0000-000000000074', 'authenticated', 'authenticated',
    'nogender29@kmla.hs.kr', '', now(), '', '', '', '', '', '', '', '', '{}', '{}', now(), now()
  );

insert into public.profiles (
  auth_user_id, pub_id, name, type, student_number, cohort, gender, academic_track,
  birthday, status, is_returning_student
)
values
  (
    '10000000-0000-0000-0000-000000000071', 'feed-alumni-29', '29기 졸업생',
    'alumni', null, 29, 'female', 'domestic', null, 'accepted', false
  ),
  (
    '10000000-0000-0000-0000-000000000072', 'feed-alumni-25', '25기 졸업생',
    'alumni', null, 25, 'male', 'domestic', null, 'accepted', false
  ),
  (
    '10000000-0000-0000-0000-000000000073', 'returning-29', '29기 복학생',
    'student', 260003, 29, 'male', 'domestic', '2008-03-01', 'accepted', true
  ),
  (
    null, 'viewer-30', '30기 학생',
    'student', 260004, 30, 'male', 'domestic', '2007-03-01', 'accepted', false
  ),
  (
    null, 'feed-alumni-29m', '29기 남성 졸업생',
    'alumni', null, 29, 'male', 'domestic', null, 'accepted', false
  ),
  (
    '10000000-0000-0000-0000-000000000074', 'feed-alumni-29n', '29기 성별 미입력 졸업생',
    'alumni', null, 29, null, null, null, 'accepted', false
  );

create temporary table feed_session_test_ids (name text primary key, id uuid not null);

insert into feed_session_test_ids
values (
  'reuse_first',
  private.create_feed_session(
    (select id from public.profiles where pub_id = 'feed-alumni-29')
  )
);
insert into feed_session_test_ids
values (
  'reuse_second',
  private.create_feed_session(
    (select id from public.profiles where pub_id = 'feed-alumni-29')
  )
);
select is(
  (select id from feed_session_test_ids where name = 'reuse_second'),
  (select id from feed_session_test_ids where name = 'reuse_first'),
  'feed session creation reuses a session created within five seconds'
);

create temporary table feed_cap_sessions (ordinal integer primary key, id uuid not null);
insert into feed_cap_sessions (ordinal, id)
select series.n,
  ('71000000-0000-0000-0000-' || lpad(series.n::text, 12, '0'))::uuid
from generate_series(1, 8) as series(n);

insert into private.feed_sessions (id, profile_id, feed_epoch, created_at, expires_at)
select cap.id, profile.id,
  statement_timestamp() - interval '20 minutes',
  statement_timestamp() - make_interval(mins => 20 - cap.ordinal),
  statement_timestamp() + interval '1 hour'
from feed_cap_sessions as cap
cross join public.profiles as profile
where profile.pub_id = 'feed-alumni-25';

insert into private.feed_pages (token, session_id, after_position)
values (
  '72000000-0000-0000-0000-000000000001',
  (select id from feed_cap_sessions where ordinal = 1),
  0
);
insert into feed_session_test_ids
values (
  'cap_new',
  private.create_feed_session(
    (select id from public.profiles where pub_id = 'feed-alumni-25')
  )
);

select ok(
  (
    select count(*) = 8
    from private.feed_sessions as session
    join public.profiles as profile on profile.id = session.profile_id
    where profile.pub_id = 'feed-alumni-25'
      and session.expires_at > statement_timestamp()
  )
    and not exists (
      select 1 from private.feed_sessions
      where id = (select id from feed_cap_sessions where ordinal = 1)
    )
    and exists (
      select 1 from private.feed_sessions
      where id = (select id from feed_session_test_ids where name = 'cap_new')
    ),
  'creating a ninth active session evicts the oldest and keeps the cap at eight'
);
select ok(
  not exists (
    select 1 from private.feed_pages
    where session_id = (select id from feed_cap_sessions where ordinal = 1)
  ),
  'evicting an old session cascades to its pages'
);

insert into public.group_memberships (group_id, profile_id)
select '20000000-0000-0000-0000-000000000003', profile.id
from public.profiles as profile
where profile.auth_user_id = '10000000-0000-0000-0000-000000000001'
on conflict (group_id, profile_id) do nothing;

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;

select set_post_reaction('90000000-0000-0000-0000-000000000003', 'like');
reset role;
select is(
  (
    select sum(event.delta)::integer
    from private.post_reaction_count_events as event
    where event.post_id = '90000000-0000-0000-0000-000000000003'
  ),
  2,
  'setting a reaction appends one count event alongside the seeded reaction'
);
set local role authenticated;
select clear_post_reaction('90000000-0000-0000-0000-000000000003');
reset role;
select is(
  (
    select sum(event.delta)::integer
    from private.post_reaction_count_events as event
    where event.post_id = '90000000-0000-0000-0000-000000000003'
  ),
  1,
  'clearing a reaction appends a negative count event'
);

select throws_ok(
  $$update private.post_reaction_count_events set delta = -delta where id = (
      select min(id) from private.post_reaction_count_events
    )$$,
  '55000', 'feed ranking events are append-only',
  'reaction count history cannot be rewritten'
);

set local role authenticated;
create temporary table bump_comments (name text primary key, id uuid);
grant select, insert on bump_comments to authenticated;

insert into bump_comments
select 'first', comment_id
from public.create_post_comment(
  '90000000-0000-0000-0000-000000000003', ' #업 ', 'identified'
);
insert into bump_comments
select 'cooldown', comment_id
from public.create_post_comment(
  '90000000-0000-0000-0000-000000000003', '#업', 'identified'
);
insert into bump_comments
select 'reply', comment_id
from public.create_post_comment(
  '90000000-0000-0000-0000-000000000003', '#업', 'identified',
  (select id from bump_comments where name = 'first')
);
insert into bump_comments
select 'edited', comment_id
from public.create_post_comment(
  '90000000-0000-0000-0000-000000000003', 'ordinary', 'identified'
);
select * from public.update_post_comment(
  (select id from bump_comments where name = 'edited'), '#업'
);
insert into bump_comments
select 'anonymous', comment_id
from public.create_post_comment(
  '90000000-0000-0000-0000-000000000001', '#업', 'anonymous'
);
reset role;

select is(
  (
    select count(*)
    from private.feed_bump_events as bump
    where bump.post_id = '90000000-0000-0000-0000-000000000003'
  ),
  1::bigint,
  'only the first exact trimmed top-level identified bump in the cooldown is effective'
);
select is(
  (
    select bump.comment_id
    from private.feed_bump_events as bump
    where bump.post_id = '90000000-0000-0000-0000-000000000003'
  ),
  (select id from bump_comments where name = 'first'),
  'the effective bump records its insertion-only source comment'
);
select ok(
  (
    select is_effective_feed_bump
    from public.list_post_comments('90000000-0000-0000-0000-000000000003')
    where comment_id = (select id from bump_comments where name = 'first')
  ),
  'the effective bump source is marked in comment reads'
);
select ok(
  not (
    select is_effective_feed_bump
    from public.list_post_comments('90000000-0000-0000-0000-000000000003')
    where comment_id = (select id from bump_comments where name = 'cooldown')
  ),
  'a cooldown #업 comment is not marked as effective'
);
set local role authenticated;
select throws_ok(
  $$select * from public.update_post_comment(
    (select id from bump_comments where name = 'first'), '#업'
  )$$,
  '22023',
  'effective #업 comments cannot be edited',
  'the effective bump source cannot be edited'
);
select throws_ok(
  $$select public.delete_post_comment(
    (select id from bump_comments where name = 'first')
  )$$,
  '22023',
  'effective #업 comments cannot be deleted',
  'the effective bump source cannot be deleted'
);
reset role;
select is(
  (
    select count(*)
    from private.feed_bump_events as bump
    where bump.comment_id = (select id from bump_comments where name = 'edited')
  ),
  0::bigint,
  'editing an ordinary comment into #업 does not create an event'
);
select is(
  (
    select count(*)
    from private.feed_bump_events as bump
    where bump.comment_id = (select id from bump_comments where name = 'anonymous')
  ),
  0::bigint,
  'anonymous #업 comments never create effective bump events'
);

-- Build enough mixed candidates to exercise both diversity limits and opaque paging.
insert into public.posts (
  id, kind, body, group_id, title, author_identity, display_author_profile_id,
  created_at, published_at
)
select
  gen_random_uuid(), 'group', 'official feed body ' || series.n,
  '20000000-0000-0000-0000-000000000001', 'official feed ' || series.n,
  case when series.n = 1 then 'staff'::public.post_identity
    else 'identified'::public.post_identity end,
  case when series.n = 1 then null
    else (select id from public.profiles where pub_id = 'kim-admin') end,
  statement_timestamp() - make_interval(secs => series.n * 10),
  statement_timestamp() - make_interval(secs => series.n * 10)
from generate_series(1, 14) as series(n);

update public.posts
set pinned_at = statement_timestamp()
where title = 'official feed 1';

insert into private.post_authors (post_id, profile_id)
select post.id, profile.id
from public.posts as post
cross join public.profiles as profile
where post.title like 'official feed %' and profile.pub_id = 'kim-admin';

insert into public.posts (
  id, kind, body, group_id, title, author_identity, display_author_profile_id,
  created_at, published_at
)
select
  gen_random_uuid(), 'group', 'makers feed body ' || series.n,
  '20000000-0000-0000-0000-000000000003', 'makers feed ' || series.n,
  case when series.n = 1 then 'anonymous'::public.post_identity
    else 'identified'::public.post_identity end,
  case when series.n = 1 then null
    else (select id from public.profiles where pub_id = 'hanbyeol-25') end,
  statement_timestamp() - make_interval(secs => series.n * 10 + 5),
  statement_timestamp() - make_interval(secs => series.n * 10 + 5)
from generate_series(1, 14) as series(n);

insert into private.post_authors (post_id, profile_id)
select post.id, profile.id
from public.posts as post
cross join public.profiles as profile
where post.title like 'makers feed %' and profile.pub_id = 'hanbyeol-25';

insert into public.posts (
  id, kind, body, timeline_profile_id, author_identity, display_author_profile_id,
  visibility, created_at, published_at
)
select
  gen_random_uuid(), 'profile', 'personal feed ' || series.n, profile.id,
  'identified', profile.id, 'public',
  statement_timestamp() - make_interval(secs => series.n * 10 + 2),
  statement_timestamp() - make_interval(secs => series.n * 10 + 2)
from generate_series(1, 6) as series(n)
cross join public.profiles as profile
where profile.pub_id = 'kim-admin';

insert into private.post_authors (post_id, profile_id)
select post.id, profile.id
from public.posts as post
cross join public.profiles as profile
where post.body like 'personal feed %' and profile.pub_id = 'kim-admin';

insert into public.posts (
  id, kind, body, timeline_profile_id, author_identity, display_author_profile_id,
  visibility, created_at, published_at
)
select
  gen_random_uuid(), 'profile', 'cross timeline candidate', timeline.id,
  'identified', author_profile.id, 'public',
  statement_timestamp() - interval '2 minutes',
  statement_timestamp() - interval '2 minutes'
from public.profiles as timeline
cross join public.profiles as author_profile
where timeline.auth_user_id = '10000000-0000-0000-0000-000000000001'
  and author_profile.pub_id = 'hanbyeol-25';

insert into private.post_authors (post_id, profile_id)
select post.id, profile.id
from public.posts as post
cross join public.profiles as profile
where post.body = 'cross timeline candidate' and profile.pub_id = 'hanbyeol-25';

create temporary table profile_media_feed_posts (
  name text primary key,
  id uuid not null
);

with media_spec (name, profile_pub_id, activity_kind) as (
  values
    ('same-cohort-avatar', 'returning-29', 'avatar_changed'::public.profile_media_activity_kind),
    ('same-cohort-cover', 'returning-29', 'cover_changed'::public.profile_media_activity_kind),
    ('different-gender-avatar', 'feed-alumni-29', 'avatar_changed'::public.profile_media_activity_kind),
    ('different-cohort-avatar', 'feed-alumni-25', 'avatar_changed'::public.profile_media_activity_kind),
    ('teacher-avatar', 'jung-teacher', 'avatar_changed'::public.profile_media_activity_kind),
    ('no-gender-avatar', 'feed-alumni-29n', 'avatar_changed'::public.profile_media_activity_kind)
), created as (
  insert into public.posts (
    id, kind, body, timeline_profile_id, author_identity, display_author_profile_id,
    visibility, created_at, published_at, activity_kind, activity_media_path
  )
  select
    gen_random_uuid(), 'profile', '', profile.id, 'identified', profile.id,
    'public', statement_timestamp() - interval '3 minutes',
    statement_timestamp() - interval '3 minutes', spec.activity_kind,
    profile.auth_user_id::text || '/' || case spec.activity_kind
      when 'avatar_changed' then 'avatar' else 'cover' end || '/' || gen_random_uuid()
  from media_spec as spec
  join public.profiles as profile on profile.pub_id = spec.profile_pub_id
  returning id, timeline_profile_id, activity_kind
)
insert into profile_media_feed_posts (name, id)
select spec.name, created.id
from created
join public.profiles as profile on profile.id = created.timeline_profile_id
join media_spec as spec
  on spec.profile_pub_id = profile.pub_id
  and spec.activity_kind = created.activity_kind;

insert into private.post_authors (post_id, profile_id)
select media_post.id, post.timeline_profile_id
from profile_media_feed_posts as media_post
join public.posts as post on post.id = media_post.id;

insert into public.post_attachments (
  id, post_id, object_path, original_filename, position, mime_type, size_bytes,
  width, height, status, ready_at
)
select attachment.id, post.id, post.id::text || '/' || attachment.id::text, 'feed.webp', 0,
  'image/webp', 2048, 320, 180, 'ready', statement_timestamp()
from public.posts as post
cross join lateral (select gen_random_uuid() as id) as attachment
where post.title = 'official feed 1';

select ok(
  private.can_access_feed_post(
    (select id from public.posts where body = 'cross timeline candidate'),
    (select id from public.profiles
      where auth_user_id = '10000000-0000-0000-0000-000000000001')
  ),
  'a student sees a cross-timeline post for an overlapping cohort'
);
select ok(
  private.can_access_feed_post(
    (select id from public.posts where body = 'cross timeline candidate'),
    (select id from public.profiles where pub_id = 'feed-alumni-29m')
  ),
  'an alumnus sees 생탐 when their cohort overlaps an accepted student cohort'
);
select ok(
  not private.can_access_feed_post(
    (select id from public.posts where body = 'cross timeline candidate'),
    (select id from public.profiles where pub_id = 'feed-alumni-29')
  ),
  'an overlapping cohort of a different gender does not see 생탐'
);
select ok(
  private.can_access_feed_post(
    (select id from public.posts where body = 'cross timeline candidate'),
    (select id from public.profiles where pub_id = 'feed-alumni-29n')
  ),
  'a viewer without a gender sees 생탐 on cohort overlap alone'
);
select ok(
  not private.can_access_feed_post(
    (select id from public.posts where body = 'cross timeline candidate'),
    (select id from public.profiles where pub_id = 'feed-alumni-25')
  ),
  'an alumnus without a currently accepted student cohort does not see 생탐'
);
select ok(
  private.can_access_feed_post(
    (select id from profile_media_feed_posts where name = 'same-cohort-avatar'),
    (select id from public.profiles
      where auth_user_id = '10000000-0000-0000-0000-000000000001')
  ),
  'a same-cohort and same-gender viewer sees an avatar activity'
);
select ok(
  private.can_access_feed_post(
    (select id from profile_media_feed_posts where name = 'same-cohort-cover'),
    (select id from public.profiles
      where auth_user_id = '10000000-0000-0000-0000-000000000001')
  ),
  'a same-cohort and same-gender viewer sees a cover activity'
);
select ok(
  not private.can_access_feed_post(
    (select id from profile_media_feed_posts where name = 'different-gender-avatar'),
    (select id from public.profiles
      where auth_user_id = '10000000-0000-0000-0000-000000000001')
  ),
  'a viewer does not see a profile media activity from a different gender'
);
select ok(
  private.can_access_feed_post(
    (select id from profile_media_feed_posts where name = 'same-cohort-avatar'),
    (select id from public.profiles where pub_id = 'feed-alumni-29n')
  ),
  'a same-cohort viewer without a gender sees a profile media activity'
);
select ok(
  private.can_access_feed_post(
    (select id from profile_media_feed_posts where name = 'no-gender-avatar'),
    (select id from public.profiles
      where auth_user_id = '10000000-0000-0000-0000-000000000001')
  ),
  'a same-cohort viewer sees the profile media activity of someone without a gender'
);
select ok(
  not private.can_access_feed_post(
    (select id from profile_media_feed_posts where name = 'different-cohort-avatar'),
    (select id from public.profiles
      where auth_user_id = '10000000-0000-0000-0000-000000000001')
  ),
  'a viewer does not see a profile media activity from a different cohort'
);
select ok(
  not private.can_access_feed_post(
    (select id from profile_media_feed_posts where name = 'same-cohort-avatar'),
    (select id from public.profiles where pub_id = 'viewer-30')
  ),
  'a returning student profile media activity does not expand to the next cohort'
);
select ok(
  private.can_access_feed_post(
    (select id from profile_media_feed_posts where name = 'teacher-avatar'),
    (select id from public.profiles
      where auth_user_id = '10000000-0000-0000-0000-000000000001')
  ),
  'a teacher profile media activity is visible to every viewer'
);

set local role anon;
select throws_ok(
  $$select * from public.list_feed_posts()$$,
  '42501', null, 'anonymous callers cannot create feed sessions'
);
reset role;

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;
create temporary table first_feed_page as
select * from public.list_feed_posts();
reset role;

select is((select count(*) from first_feed_page), 20::bigint, 'feed pages contain 20 posts');
select is(
  (select count(distinct feed_epoch) from first_feed_page),
  1::bigint,
  'every row carries the exact stable server feed epoch'
);
select isnt(
  (select next_page_token from first_feed_page limit 1),
  null::uuid,
  'the next page is represented by an opaque server token'
);
select ok(
  (select count(*) <= 10 from first_feed_page
    where group_id = '20000000-0000-0000-0000-000000000001')
    and (select count(*) <= 10 from first_feed_page
      where group_id = '20000000-0000-0000-0000-000000000003'),
  'each group contributes at most ten posts while alternatives can fill the page'
);
select ok(
  (select count(*) <= 4 from first_feed_page
    where kind = 'profile' and author_pub_id = 'kim-admin'),
  'one personal author contributes at most four posts per page'
);
select ok(
  not exists (
    select 1
    from (
      select group_id,
        lag(group_id, 1) over (order by feed_position) as previous_one,
        lag(group_id, 2) over (order by feed_position) as previous_two,
        lag(group_id, 3) over (order by feed_position) as previous_three
      from first_feed_page
    ) as ordered
    where group_id is not null
      and group_id = previous_one and group_id = previous_two and group_id = previous_three
  ),
  'a group never occupies four consecutive slots while alternatives exist'
);
select ok(
  exists (
    select 1 from first_feed_page
    where author_identity = 'anonymous'
      and author_pub_id is null and author_name is null and author_avatar_path is null
  ),
  'anonymous post authors remain hidden in feed output'
);
select ok(
  exists (
    select 1 from first_feed_page
    where author_identity = 'staff' and author_pub_id = 'kim-admin'
      and author_name = '김관리' and author_label = '운영진'
  ),
  'staff posts expose the canonical author profile while retaining the staff label'
);
-- 고정은 그룹 게시물 탭 안의 상태라 홈 피드에는 고정 여부를 싣지 않는다(기능 명세 §8.11).
select ok(
  pg_catalog.pg_get_function_result('public.list_feed_posts(uuid)'::regprocedure) not like '%is_pinned%',
  'feed output does not carry group post pinned state'
);
select ok(
  exists (
    select 1 from first_feed_page
    where attachments @> '[{"original_filename":"feed.webp","size_bytes":2048}]'::jsonb
  ),
  'feed output includes ordered attachment metadata'
);

insert into public.posts (
  id, kind, body, group_id, title, author_identity, display_author_profile_id,
  created_at, published_at
)
select gen_random_uuid(), 'group', 'created after feed epoch',
  '20000000-0000-0000-0000-000000000001', 'after session', 'identified', profile.id,
  statement_timestamp(), statement_timestamp()
from public.profiles as profile where profile.pub_id = 'kim-admin';
insert into private.post_authors (post_id, profile_id)
select post.id, profile.id
from public.posts as post
cross join public.profiles as profile
where post.title = 'after session' and profile.pub_id = 'kim-admin';

set local role authenticated;
create temporary table second_feed_page as
select * from public.list_feed_posts(
  (select next_page_token from first_feed_page limit 1)
);
reset role;

select is(
  (select count(*) from second_feed_page where title = 'after session'),
  0::bigint,
  'posts published after the epoch never enter later pages of the session'
);
select is(
  (select count(distinct feed_epoch) from second_feed_page),
  1::bigint,
  'later pages retain one epoch'
);
select is(
  (select min(feed_epoch) from second_feed_page),
  (select min(feed_epoch) from first_feed_page),
  'later pages retain the exact first-page epoch'
);

delete from public.group_memberships
where group_id = '20000000-0000-0000-0000-000000000003'
  and profile_id = (
    select id from public.profiles
    where auth_user_id = '10000000-0000-0000-0000-000000000001'
  );

select ok(
  not exists (
    select 1
    from private.feed_sessions as session
    join public.posts as post on post.id = any(session.post_ids)
    where session.id = (
      select page.session_id from private.feed_pages as page
      where page.token = (select next_page_token from first_feed_page limit 1)
    )
      and post.group_id = '20000000-0000-0000-0000-000000000003'
      and private.can_access_feed_post(
        post.id,
        (select id from public.profiles
          where auth_user_id = '10000000-0000-0000-0000-000000000001')
      )
  ),
  'delivery access checks immediately remove posts from a group the viewer left'
);

select ok(
  to_regclass('public.feed_read_states') is null
    and not exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'profiles'
        and column_name in ('last_feed_seen_at', 'feed_seen_at')
    ),
  'the integrated feed adds no server-side read or new-post state'
);

-- 랭킹 이벤트 purge 가드(삭제 및 보존 정책 §7.4). 게시물을 하드 삭제하려면 외래 키 CASCADE가
-- append-only 트리거를 통과해야 하고, 그 통과는 정리 경로가 스스로를 밝힐 때만 허용된다.
-- 가드는 트랜잭션 지역 설정이라 이 블록을 파일 맨 끝에 둔다. 한 번 켜면 되돌릴 자리가 없다.
-- 앞의 "그룹을 떠난 뷰어" 검증이 이 사용자의 멤버십을 지웠다. 댓글과 반응을 남기려면 되돌린다.
insert into public.group_memberships (group_id, profile_id)
select '20000000-0000-0000-0000-000000000003', profile.id
from public.profiles as profile
where profile.auth_user_id = '10000000-0000-0000-0000-000000000001'
on conflict (group_id, profile_id) do nothing;

insert into public.posts (
  id, kind, body, group_id, title, author_identity, display_author_profile_id,
  created_at, published_at
)
values (
  '90000000-0000-0000-0000-0000000000ff', 'group', 'purge guard body',
  '20000000-0000-0000-0000-000000000003', 'purge guard', 'identified',
  (select id from public.profiles
    where auth_user_id = '10000000-0000-0000-0000-000000000001'),
  statement_timestamp(), statement_timestamp()
);
insert into private.post_authors (post_id, profile_id)
select '90000000-0000-0000-0000-0000000000ff', profile.id
from public.profiles as profile
where profile.auth_user_id = '10000000-0000-0000-0000-000000000001';

set local role authenticated;
select comment_id from public.create_post_comment(
  '90000000-0000-0000-0000-0000000000ff', '#업', 'identified'
);
select set_post_reaction('90000000-0000-0000-0000-0000000000ff', 'like');
reset role;

select ok(
  exists (
    select 1 from private.feed_bump_events
    where post_id = '90000000-0000-0000-0000-0000000000ff'
  )
    and exists (
      select 1 from private.post_reaction_count_events
      where post_id = '90000000-0000-0000-0000-0000000000ff'
    ),
  'the purge fixture has both a bump event and a reaction count event'
);
select throws_ok(
  $$delete from public.posts
    where id = '90000000-0000-0000-0000-0000000000ff'$$,
  '55000', 'feed ranking events are append-only',
  'deleting a post without the purge guard is blocked by its ranking events'
);

select set_config('app.feed_event_purge', 'on', true);

select throws_ok(
  $$update private.feed_bump_events set effective_at = now()
    where post_id = '90000000-0000-0000-0000-0000000000ff'$$,
  '55000', 'feed ranking events are append-only',
  'the purge guard never opens UPDATE, only DELETE'
);
select lives_ok(
  $$delete from public.posts
    where id = '90000000-0000-0000-0000-0000000000ff'$$,
  'the purge guard lets a post deletion cascade through its ranking events'
);
select ok(
  not exists (
    select 1 from private.feed_bump_events
    where post_id = '90000000-0000-0000-0000-0000000000ff'
  )
    and not exists (
      select 1 from private.post_reaction_count_events
      where post_id = '90000000-0000-0000-0000-0000000000ff'
    ),
  'cascading a post deletion removes both kinds of ranking event'
);

-- `create_feed_session()`은 접근 조건을 `can_access_feed_post()`와 따로 집합 조건으로 쓴다. 두 조건이
-- 어긋나면 세션에 볼 수 없는 글이 들어가거나 볼 수 있는 글이 빠지므로, 픽스처의 모든 승인 프로필에서
-- 같은 게시물을 고르는지 확인한다. 앞선 검사가 만든 세션은 5초 재사용에 걸리므로 먼저 지운다.
delete from private.feed_sessions;
create temporary table feed_access_sessions as
select profile.id as profile_id, private.create_feed_session(profile.id) as session_id
from public.profiles as profile
where profile.status = 'accepted' and profile.deleted_at is null;

select is_empty(
  $$
    (
      select session.profile_id, unnest(entry.post_ids)
      from feed_access_sessions as session
      join private.feed_sessions as entry on entry.id = session.session_id
      except
      select session.profile_id, post.id
      from feed_access_sessions as session
      cross join public.posts as post
      where private.can_access_feed_post(post.id, session.profile_id)
    )
    union all
    (
      select session.profile_id, post.id
      from feed_access_sessions as session
      cross join public.posts as post
      where private.can_access_feed_post(post.id, session.profile_id)
      except
      select session.profile_id, unnest(entry.post_ids)
      from feed_access_sessions as session
      join private.feed_sessions as entry on entry.id = session.session_id
    )
  $$,
  'feed sessions hold exactly the posts can_access_feed_post allows for every profile'
);

select * from finish();
rollback;

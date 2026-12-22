begin;

create extension if not exists pgtap with schema extensions;
select plan(23);

-- 게시물 스크랩(기능 명세 §8.19). 보는 사람 = 시드 학생(홍길동, profile 1).
--   29기 수학 탐구(…0002)는 멤버, 메이커스 랩(…0003)은 비멤버다.
--   이한별(profile 4)·박새벽(profile 5)이 글을 쓴다. 게시 RPC 대신 행을 직접 넣어 스크랩 판정만 본다.
create temp table ids (name text primary key, id uuid);
grant select on table ids to authenticated;

insert into ids (name, id) values
  ('member_group', gen_random_uuid()),
  ('member_anonymous', gen_random_uuid()),
  ('outsider_group', gen_random_uuid()),
  ('public_profile', gen_random_uuid()),
  ('private_profile', gen_random_uuid()),
  ('own_draft', gen_random_uuid());

insert into public.posts (
  id, kind, group_id, timeline_profile_id, title, body, author_identity,
  display_author_profile_id, visibility, published_at
)
values
  ((select id from ids where name = 'member_group'), 'group',
    '20000000-0000-0000-0000-000000000002', null, '적분 질문', '본문',
    'identified', 4, null, now()),
  ((select id from ids where name = 'member_anonymous'), 'group',
    '20000000-0000-0000-0000-000000000002', null, '익명 글', '누가 썼을까',
    'anonymous', null, null, now()),
  ((select id from ids where name = 'outsider_group'), 'group',
    '20000000-0000-0000-0000-000000000003', null, '비밀 글', '멤버만',
    'identified', 4, null, now()),
  ((select id from ids where name = 'public_profile'), 'profile',
    null, 5, null, '전체 공개 글', 'identified', 5, 'public', now()),
  ((select id from ids where name = 'private_profile'), 'profile',
    null, 5, null, '나만 보기', 'identified', 5, 'private', now()),
  ((select id from ids where name = 'own_draft'), 'group',
    '20000000-0000-0000-0000-000000000002', null, '초안', '아직',
    'identified', 1, null, null);

insert into private.post_authors (post_id, profile_id)
select id, case
  when name in ('public_profile', 'private_profile') then 5
  when name = 'own_draft' then 1
  else 4
end
from ids;

-- 다른 사람(profile 4)이 담아 둔 행. 보는 사람에게 읽히지 않아야 한다.
insert into public.post_scraps (profile_id, post_id)
select 4, id from ids where name = 'member_group';

select ok(
  (select relrowsecurity from pg_class where oid = 'public.post_scraps'::regclass),
  'post scraps have RLS enabled'
);
select ok(
  has_table_privilege('authenticated', 'public.post_scraps', 'SELECT')
    and has_table_privilege('authenticated', 'public.post_scraps', 'INSERT')
    and has_table_privilege('authenticated', 'public.post_scraps', 'DELETE'),
  'authenticated clients can read, add and remove scraps'
);
select ok(
  not has_table_privilege('authenticated', 'public.post_scraps', 'UPDATE'),
  'authenticated clients cannot update scraps'
);
select ok(
  not has_table_privilege('anon', 'public.post_scraps', 'SELECT'),
  'anonymous clients cannot read scraps'
);
select ok(
  has_function_privilege('authenticated', 'public.list_my_scrapped_posts()', 'EXECUTE'),
  'authenticated clients can list their scrapped posts'
);
select ok(
  not has_function_privilege('anon', 'public.list_my_scrapped_posts()', 'EXECUTE'),
  'anonymous clients cannot list scrapped posts'
);

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;

select is(
  (select count(*) from public.post_scraps), 0::bigint,
  'another member''s scraps are not readable'
);

select lives_ok(
  $$insert into public.post_scraps (post_id, created_at)
    select id, '2000-01-01 00:00:00+00'::timestamptz from ids where name = 'member_group'$$,
  'a member can scrap a group post they can read'
);
select is(
  (select created_at from public.post_scraps), now(),
  'the scrap time is server-controlled'
);
select lives_ok(
  $$insert into public.post_scraps (post_id)
    select id from ids where name in ('member_anonymous', 'public_profile')$$,
  'anonymous group posts and public profile posts can be scrapped'
);
select lives_ok(
  $$insert into public.post_scraps (post_id)
    select id from ids where name = 'member_group'
    on conflict (profile_id, post_id) do nothing$$,
  'scrapping the same post again is absorbed'
);

select throws_ok(
  $$insert into public.post_scraps (post_id) select id from ids where name = 'outsider_group'$$,
  '42501', null, 'a post in a group the viewer is not in cannot be scrapped'
);
select throws_ok(
  $$insert into public.post_scraps (post_id) select id from ids where name = 'private_profile'$$,
  '42501', null, 'someone else''s private profile post cannot be scrapped'
);
select throws_ok(
  $$insert into public.post_scraps (post_id) select id from ids where name = 'own_draft'$$,
  '42501', null, 'an unpublished draft cannot be scrapped even by its author'
);
select throws_ok(
  $$insert into public.post_scraps (profile_id, post_id) select 5, id from ids where name = 'member_anonymous'$$,
  '42501', null, 'a scrap cannot be added for another profile'
);

select is(
  (select array_agg(ids.name order by ids.name)
    from public.list_my_scrapped_posts() as listed join ids on ids.id = listed.post_id),
  array['member_anonymous', 'member_group', 'public_profile'],
  'the list returns the viewer''s own scraps'
);
select is(
  (select group_slug from public.list_my_scrapped_posts()
    where post_id = (select id from ids where name = 'member_group')),
  (select slug from public.groups where id = '20000000-0000-0000-0000-000000000002'),
  'a group post carries its group slug'
);
select is(
  (select timeline_pub_id from public.list_my_scrapped_posts()
    where post_id = (select id from ids where name = 'public_profile')),
  (select pub_id from public.profiles where id = 5),
  'a profile post carries its timeline public id'
);

reset role;

-- 담은 뒤 비공개로 바뀐 글은 지울 수 있게 목록에 남되 주소를 싣지 않는다.
update public.posts set display_author_profile_id = 5, visibility = 'private'
where id = (select id from ids where name = 'public_profile');
-- 지워진 글의 스크랩은 함께 사라진다.
delete from public.posts where id = (select id from ids where name = 'member_anonymous');

-- 상한: 남은 2개(member_group, public_profile)에 498개를 더해 500개를 채운다.
insert into public.posts (
  id, kind, group_id, title, body, author_identity, display_author_profile_id, published_at
)
select gen_random_uuid(), 'group', '20000000-0000-0000-0000-000000000002',
  '채우기 ' || n, '', 'identified', 4, now()
from generate_series(1, 498) as n;
insert into public.post_scraps (profile_id, post_id)
select 1, post.id from public.posts as post where post.title like '채우기 %';

set local role authenticated;

select is(
  (select array_agg(ids.name order by ids.name)
    from public.list_my_scrapped_posts() as listed join ids on ids.id = listed.post_id),
  array['member_group', 'public_profile'],
  'a post that became unreadable stays listed and a deleted post takes its scrap with it'
);
select ok(
  (select kind is null and timeline_pub_id is null from public.list_my_scrapped_posts()
    where post_id = (select id from ids where name = 'public_profile')),
  'an unreadable post carries no kind or address'
);
select throws_ok(
  $$insert into public.post_scraps (post_id) select id from ids where name = 'own_draft'$$,
  '42501', null, 'a rejected post is reported before the limit'
);

reset role;
insert into public.posts (
  id, kind, group_id, title, body, author_identity, display_author_profile_id, published_at
)
values ('30000000-0000-0000-0000-0000000005ff', 'group',
  '20000000-0000-0000-0000-000000000002', '넘치는 글', '', 'identified', 4, now());
set local role authenticated;

select throws_ok(
  $$insert into public.post_scraps (post_id) values ('30000000-0000-0000-0000-0000000005ff')$$,
  '54000', null, 'the 501st scrap is refused'
);
select lives_ok(
  $$delete from public.post_scraps
    where post_id = (select id from ids where name = 'member_group');
    insert into public.post_scraps (post_id) values ('30000000-0000-0000-0000-0000000005ff')$$,
  'removing a scrap makes room for another'
);

select * from finish();
rollback;

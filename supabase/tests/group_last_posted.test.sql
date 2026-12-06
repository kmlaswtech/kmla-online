-- 그룹 목록의 최근 게시물 활동 순서(기능 명세 §7.3). 최신 글 시각은 읽을 때 계산한다. 글을 발행할 때
-- 그룹 행을 고치면 `create_group_post`의 공유 잠금과 맞물려 같은 그룹의 동시 발행이 교착에 빠진다.
begin;

create extension if not exists pgtap with schema extensions;
select plan(4);

-- 학생(auth …0001)은 학교 공지(…0001, 글 있음)와 주말 산책단(…0005, 글 없음)의 멤버다.
select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;

select is(
  (select last_posted_at from public.get_my_group_last_posted_at()
   where group_id = '20000000-0000-0000-0000-000000000001'),
  '2026-08-13 03:00:00+00'::timestamptz,
  'a group with posts reports its newest published post'
);

select is(
  (select count(*) from public.get_my_group_last_posted_at()
   where group_id = '20000000-0000-0000-0000-000000000005' and last_posted_at is null),
  1::bigint,
  'a group without posts still appears with no time'
);

select is(
  (select count(*) from public.get_my_group_last_posted_at()
   where group_id = '20000000-0000-0000-0000-000000000003'),
  0::bigint,
  'groups the caller has not joined are not reported'
);

reset role;

create temporary table group_row_before on commit drop as
select xmin::text as version
from public.groups
where id = '20000000-0000-0000-0000-000000000005';

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;

select public.create_group_post(
  '20000000-0000-0000-0000-000000000005', '새 글', '본문', 'identified'
);

reset role;

select is(
  (select xmin::text from public.groups where id = '20000000-0000-0000-0000-000000000005'),
  (select version from group_row_before),
  'publishing a group post leaves the group row untouched'
);

select * from finish();
rollback;

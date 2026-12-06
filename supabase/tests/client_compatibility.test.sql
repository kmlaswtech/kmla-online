-- 필수 업데이트 판단 기준(기능 명세 §3.7). 로그인 전 화면도 확인하므로 비로그인 사용자도 부른다.
begin;

create extension if not exists pgtap with schema extensions;
select plan(3);

set local role anon;

select ok(
  public.get_min_client_version() >= 1,
  'a signed-out client reads the minimum compatible client version'
);

reset role;

select set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000001', true);
set local role authenticated;

select ok(
  public.get_min_client_version() >= 1,
  'a signed-in client reads the minimum compatible client version'
);

reset role;

select is(
  pg_catalog.format_type(
    (select prorettype from pg_catalog.pg_proc where oid = 'public.get_min_client_version()'::regprocedure),
    null
  ),
  'integer',
  'the minimum version is a plain integer'
);

select * from finish();
rollback;

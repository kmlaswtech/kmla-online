-- 공식 그룹 멤버십 동기화의 잠금 순서. 프로필 동기화는 advisory lock을 먼저 잡고 멤버 수 갱신으로
-- 그룹 행을 나중에 잠근다. 가입 대상 변경이 그룹 행을 먼저 잡으면 둘이 동시에 돌 때 교착에 빠진다.
begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select plan(4);

do $$
begin
  perform extensions.dblink_connect(
    'eligibility_change',
    'host=' || host(inet_server_addr())
      || ' port=' || inet_server_port()::text
      || ' dbname=' || current_database()
      || ' user=postgres password=postgres sslmode=disable'
  );
  -- kim-admin(앱 관리자)으로 부른다. 대상을 지금과 같게 저장해 커밋되는 변화가 없게 한다.
  perform extensions.dblink_exec(
    'eligibility_change',
    $query$set "request.jwt.claim.sub" = '10000000-0000-0000-0000-000000000098'$query$
  );
  perform pg_catalog.pg_advisory_lock(4815162342);
end;
$$;

select is(
  extensions.dblink_send_query(
    'eligibility_change',
    $query$
      select added_count, removed_count
      from public.update_official_group_eligibility(
        '20000000-0000-0000-0000-000000000001', 'profile_types',
        array['student']::public.profile_type[], null
      )
    $query$
  ),
  1,
  'an eligibility change starts on an independent connection'
);

select pg_sleep(0.3);

select ok(
  extensions.dblink_is_busy('eligibility_change') = 1,
  'the eligibility change waits behind the membership advisory lock'
);

-- 잠금을 확인만 하고 곧바로 되돌린다. 잡은 채로 두면 아래에서 다른 연결이 이 행을 기다린다.
select throws_ok(
  $outer$do $probe$
    begin
      perform 1 from public.groups
      where id = '20000000-0000-0000-0000-000000000001'
      for update nowait;
      raise exception 'group row is free' using errcode = 'P0001';
    end
  $probe$$outer$,
  'P0001',
  'group row is free',
  'the eligibility change does not hold the group row while it waits'
);

do $$
begin
  perform pg_catalog.pg_advisory_unlock(4815162342);
end;
$$;

select results_eq(
  $$select added_count, removed_count
    from extensions.dblink_get_result('eligibility_change')
      as result(added_count bigint, removed_count bigint)$$,
  $$values (0::bigint, 0::bigint)$$,
  'the eligibility change completes once the lock is free'
);

do $$
begin
  perform result.added_count
  from extensions.dblink_get_result('eligibility_change')
    as result(added_count bigint, removed_count bigint);
  perform extensions.dblink_disconnect('eligibility_change');
end;
$$;

select * from finish();
rollback;

-- 공식 그룹 멤버십 동기화의 잠금 순서. 프로필 동기화는 advisory lock을 먼저 잡고 멤버 수 갱신으로
-- 그룹 행을 나중에 잠근다. 가입 대상 변경이 그룹 행을 먼저 잡으면 둘이 동시에 돌 때 교착에 빠진다.
begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select plan(8);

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

-- 앱 관리자 임명도 같은 순서를 따라야 한다. 프로필 행을 잡은 채 동기화 잠금을 기다리면, 그 잠금을
-- 쥔 쪽이 이 프로필의 멤버십을 넣으려다 서로 기다린다.
do $$
begin
  perform extensions.dblink_connect(
    'role_change',
    'host=' || host(inet_server_addr())
      || ' port=' || inet_server_port()::text
      || ' dbname=' || current_database()
      || ' user=postgres password=postgres sslmode=disable'
  );
  perform extensions.dblink_exec(
    'role_change',
    format(
      'set "request.jwt.claims" = %L',
      jsonb_build_object(
        'sub', '10000000-0000-0000-0000-000000000098',
        'amr', jsonb_build_array(jsonb_build_object(
          'method', 'password', 'timestamp', extract(epoch from now())
        ))
      )::text
    )
  );
  perform pg_catalog.pg_advisory_lock(4815162342);
end;
$$;

select is(
  extensions.dblink_send_query(
    'role_change',
    $query$
      select is_app_admin from public.admin_set_app_admin(
        (select id from public.profiles where pub_id = 'legacy-member'), true
      )
    $query$
  ),
  1,
  'an app admin appointment starts on an independent connection'
);

select pg_sleep(0.3);

select ok(
  extensions.dblink_is_busy('role_change') = 1,
  'the appointment waits behind the membership advisory lock'
);

select throws_ok(
  $outer$do $probe$
    begin
      perform 1 from public.profiles where pub_id = 'legacy-member' for update nowait;
      raise exception 'profile row is free' using errcode = 'P0001';
    end
  $probe$$outer$,
  'P0001',
  'profile row is free',
  'the appointment does not hold the profile row while it waits'
);

do $$
begin
  perform pg_catalog.pg_advisory_unlock(4815162342);
end;
$$;

select is(
  (select is_app_admin from extensions.dblink_get_result('role_change') as result(is_app_admin boolean)),
  true,
  'the appointment completes once the lock is free'
);

-- 연결에서 커밋된 임명을 되돌린다.
do $$
begin
  perform result.is_app_admin
  from extensions.dblink_get_result('role_change') as result(is_app_admin boolean);
  perform extensions.dblink_exec(
    'role_change',
    $query$update public.profiles set role = 'member' where pub_id = 'legacy-member'$query$
  );
  perform extensions.dblink_exec(
    'role_change',
    $query$delete from public.notifications
      where recipient_profile_id = (select id from public.profiles where pub_id = 'legacy-member')
        and kind in ('official_group_joined', 'official_group_left', 'app_admin_granted', 'app_admin_revoked')$query$
  );
  perform extensions.dblink_disconnect('role_change');
end;
$$;

select * from finish();
rollback;

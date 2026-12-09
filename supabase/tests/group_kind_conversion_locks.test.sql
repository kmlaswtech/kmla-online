-- 그룹 종류 전환(§7.21)과 동시에 도는 그룹 작업의 잠금. 종류가 바뀔 수 있으므로 종류를 읽는 쪽은
-- 그룹 행을 잠근 뒤 읽어야 하고, 공식 그룹 동기화로 이어질 수 있는 쪽은 동기화 잠금을 먼저 잡는다.
begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select plan(5);

create temporary table lock_groups (
  label text primary key,
  group_id uuid not null
) on commit drop;

-- 각 연결은 자동 커밋한다. 만든 그룹은 끝에서 지운다.
do $$
declare
  connection_name text;
begin
  foreach connection_name in array array['converter', 'joiner', 'transferer'] loop
    perform extensions.dblink_connect(
      connection_name,
      'host=' || host(inet_server_addr())
        || ' port=' || inet_server_port()::text
        || ' dbname=' || current_database()
        || ' user=postgres password=postgres sslmode=disable'
    );
  end loop;
  perform extensions.dblink_exec(
    'converter', $query$set "request.jwt.claim.sub" = '10000000-0000-0000-0000-000000000098'$query$
  );
  perform extensions.dblink_exec(
    'transferer', $query$set "request.jwt.claim.sub" = '10000000-0000-0000-0000-000000000098'$query$
  );
  -- jung-teacher(교사)가 초대 링크로 들어온다. 재학생 대상 공식 그룹의 가입 대상 밖이다.
  perform extensions.dblink_exec(
    'joiner', $query$set "request.jwt.claim.sub" = '10000000-0000-0000-0000-000000000099'$query$
  );
end;
$$;

insert into lock_groups
select 'invite-race', result.group_id
from extensions.dblink(
  'converter',
  $query$select group_id from public.create_group(
    p_kind => 'unofficial', p_name => '초대 경쟁 그룹',
    p_visibility => 'private', p_join_method => 'approval')$query$
) as result(group_id uuid);

insert into lock_groups
select 'transfer-race', result.group_id
from extensions.dblink(
  'transferer',
  $query$select group_id from public.create_group(
    p_kind => 'unofficial', p_name => '이전 경쟁 그룹',
    p_visibility => 'private', p_join_method => 'approval')$query$
) as result(group_id uuid);

select extensions.dblink_exec(
  'converter',
  format(
    $query$insert into private.group_invites (group_id, token, created_by, expires_at, allowed_profile_types)
      select %L, md5('kind-conversion-lock'), profile.id, now() + interval '1 hour', array['teacher']::public.profile_type[]
      from public.profiles as profile where profile.pub_id = 'kim-admin'$query$,
    (select group_id from lock_groups where label = 'invite-race')
  )
);

-- 전환이 그룹 행을 쥔 채 커밋을 미루는 사이 초대를 수락한다. 수락은 전환이 커밋된 뒤의 종류를 봐야 한다.
select extensions.dblink_exec('converter', 'begin');
select result.added_count
from extensions.dblink(
  'converter',
  format(
    $query$select added_count from public.convert_group_to_official(%L, 'profile_types', array['student']::public.profile_type[], null)$query$,
    (select group_id from lock_groups where label = 'invite-race')
  )
) as result(added_count bigint);

select is(
  extensions.dblink_send_query(
    'joiner', $query$select public.accept_group_invite(md5('kind-conversion-lock'))$query$
  ),
  1,
  'an invite acceptance starts while the conversion is open'
);

select pg_sleep(0.3);

select ok(
  extensions.dblink_is_busy('joiner') = 1,
  'the acceptance waits for the converting transaction'
);

select extensions.dblink_exec('converter', 'commit');

do $$
begin
  perform result.slug
  from extensions.dblink_get_result('joiner', false) as result(slug text);
  perform result.slug
  from extensions.dblink_get_result('joiner', false) as result(slug text);
end;
$$;

select ok(
  not exists (
    select 1
    from public.group_memberships as membership
    join public.profiles as profile on profile.id = membership.profile_id
    where membership.group_id = (select group_id from lock_groups where label = 'invite-race')
      and profile.pub_id = 'jung-teacher'
  ),
  'an acceptance that lost the race does not join the now official group'
);

-- 소유권 이전은 공식 그룹이 아니어도 동기화 잠금을 먼저 잡는다. 기다리는 사이 공식으로 바뀌면 그룹 행을
-- 쥔 채 동기화 잠금을 기다리다 프로필 동기화와 교착에 빠지기 때문이다.
select extensions.dblink_exec(
  'converter',
  format(
    $query$insert into public.group_memberships (group_id, profile_id, role)
      select %L, profile.id, 'admin' from public.profiles as profile where profile.pub_id = 'hanbyeol-25'$query$,
    (select group_id from lock_groups where label = 'transfer-race')
  )
);

do $$
begin
  perform pg_catalog.pg_advisory_lock(4815162342);
end;
$$;

select is(
  extensions.dblink_send_query(
    'transferer',
    format(
      $query$select public.transfer_group_ownership(%L,
        (select membership.id from public.group_memberships as membership
         join public.profiles as profile on profile.id = membership.profile_id
         where membership.group_id = %L and profile.pub_id = 'hanbyeol-25'))$query$,
      (select group_id from lock_groups where label = 'transfer-race'),
      (select group_id from lock_groups where label = 'transfer-race')
    )
  ),
  1,
  'an unofficial ownership transfer starts on an independent connection'
);

select pg_sleep(0.3);

select ok(
  extensions.dblink_is_busy('transferer') = 1,
  'the unofficial ownership transfer waits behind the membership advisory lock'
);

do $$
begin
  perform pg_catalog.pg_advisory_unlock(4815162342);
  perform result.done
  from extensions.dblink_get_result('transferer', false) as result(done text);
  perform result.done
  from extensions.dblink_get_result('transferer', false) as result(done text);
end;
$$;

-- 연결에서 커밋한 그룹과 그 알림을 지운다.
select extensions.dblink_exec(
  'converter',
  format(
    $query$delete from public.notifications where group_id in (%L, %L);
      delete from public.groups where id in (%L, %L)$query$,
    (select group_id from lock_groups where label = 'invite-race'),
    (select group_id from lock_groups where label = 'transfer-race'),
    (select group_id from lock_groups where label = 'invite-race'),
    (select group_id from lock_groups where label = 'transfer-race')
  )
);

do $$
begin
  perform extensions.dblink_disconnect('converter');
  perform extensions.dblink_disconnect('joiner');
  perform extensions.dblink_disconnect('transferer');
end;
$$;

select * from finish();
rollback;

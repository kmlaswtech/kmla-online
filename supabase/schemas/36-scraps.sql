-- Declarative schema source of truth. Edit this file first, then generate and manually review the migration.

-- 게시물 스크랩. 스크랩한 본인만 보는 저장 목록이라 수를 세지도 작성자에게 알리지도 않는다.
-- 누가 무엇을 담았는지는 본인 행만 읽히는 RLS로 가리고, 쓰기도 테이블 API로 연다.
create table if not exists public.post_scraps (
  profile_id bigint not null default private.current_profile_id(),
  post_id uuid not null,
  created_at timestamp with time zone not null default now()
);

alter table public.post_scraps owner to postgres;

alter table only public.post_scraps
  add constraint post_scraps_pkey primary key (profile_id, post_id);

-- 게시물이 지워질 때 CASCADE가 스크랩한 사람 수만큼 행을 찾는다.
create index post_scraps_post_id_idx on public.post_scraps using btree (post_id);

alter table only public.post_scraps
  add constraint post_scraps_post_id_fkey
  foreign key (post_id) references public.posts (id) on delete cascade;

-- 탈퇴는 프로필 행을 남기므로 `withdraw_account()`가 직접 지운다. CASCADE는 행이 실제로 지워질 때를 위한 것이다.
alter table only public.post_scraps
  add constraint post_scraps_profile_id_fkey
  foreign key (profile_id) references public.profiles (id) on delete cascade;

-- 담은 시각은 서버가 정하고, 한 사람이 담을 수 있는 수를 500개로 묶는다. 화면이 내 스크랩 ID를 한 번에
-- 읽어 버튼 상태를 그리므로 상한이 없으면 그 응답이 끝없이 자란다. 넘으면 오래된 것을 밀어내지 않고 거절한다.
create or replace function private.prepare_post_scrap() returns trigger
  language plpgsql security definer
  set search_path to ''
  as $$
begin
  new.created_at := now();

  -- 이미 담은 글을 다시 담는 요청은 상한과 무관하다. 뒤따르는 `on conflict do nothing`이 흡수한다.
  if exists (
    select 1 from public.post_scraps as scrap
    where scrap.profile_id = new.profile_id and scrap.post_id = new.post_id
  ) then
    return new;
  end if;

  -- 작성자는 `can_read_post()`로 자기 초안을 읽을 수 있지만 초안은 담을 대상이 아니다. 이 검사는 RLS보다
  -- 먼저 돌므로 읽을 수 없는 글과 같은 오류로 거절한다 -- 다르게 답하면 아무 ID나 넣어 게시 여부를 알아낸다.
  if not exists (
    select 1 from public.posts as post
    where post.id = new.post_id and post.published_at is not null
  ) then
    raise exception 'post is not readable' using errcode = '42501';
  end if;

  -- 같은 사람의 동시 요청이 함께 상한을 통과하지 못하게 한다.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('post_scraps:' || new.profile_id::text, 0)
  );
  if (
    select count(*) from public.post_scraps as scrap
    where scrap.profile_id = new.profile_id
  ) >= 500 then
    raise exception 'too many scraps' using errcode = '54000';
  end if;

  return new;
end;
$$;

alter function private.prepare_post_scrap() owner to postgres;

create or replace trigger post_scraps_prepare
before insert on public.post_scraps
for each row execute function private.prepare_post_scrap();

alter table public.post_scraps enable row level security;

create policy post_scraps_select_own on public.post_scraps
  for select to authenticated
  using (profile_id = (select private.current_profile_id()));

-- 읽을 수 있는 글만 담는다. 담은 뒤 읽기 권한을 잃은 글은 행을 남기고 목록이 주소 없이 돌려준다.
create policy post_scraps_insert_own on public.post_scraps
  for insert to authenticated
  with check (
    profile_id = (select private.current_profile_id())
    and private.can_read_post(post_id)
  );

create policy post_scraps_delete_own on public.post_scraps
  for delete to authenticated
  using (profile_id = (select private.current_profile_id()));

-- 스크랩 목록 화면. 내 스크랩을 최근에 담은 순으로 모두 돌려준다. 카드 내용은 화면이
-- `list_post_previews`로 읽으므로 여기서는 상세로 가는 주소에 필요한 값만 싣는다. 그룹을 나갔거나
-- 비공개로 바뀌어 지금 읽을 수 없는 글은 `kind`와 주소 값을 비워 돌려준다 -- 빼 버리면 상한을 채운
-- 행을 사용자가 지울 길이 없다. 상한이 500개라 페이지를 나누지 않는다.
create or replace function public.list_my_scrapped_posts()
  returns table (
    post_id uuid,
    scrapped_at timestamp with time zone,
    kind public.post_kind,
    group_slug text,
    timeline_pub_id text
  )
  language plpgsql stable security definer
  set search_path to ''
  as $$
declare
  caller_profile_id bigint := private.current_profile_id();
begin
  if auth.uid() is null or caller_profile_id is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;

  return query
  select
    scrap.post_id,
    scrap.created_at,
    case when access.readable then post.kind end,
    case when access.readable then grp.slug end,
    case when access.readable then timeline.pub_id end
  from public.post_scraps as scrap
  join public.posts as post on post.id = scrap.post_id
  left join public.groups as grp on grp.id = post.group_id
  -- 타임라인 주인이 탈퇴 처리된 개인 게시물은 상세에서 숨으므로 읽을 수 없는 글로 친다.
  left join public.profiles as timeline
    on timeline.id = post.timeline_profile_id
    and timeline.status = 'accepted'
    and timeline.deleted_at is null
  cross join lateral (
    select post.published_at is not null
      and (post.kind <> 'profile' or timeline.id is not null)
      and private.can_read_post(post.id) as readable
  ) as access
  where scrap.profile_id = caller_profile_id
  order by scrap.created_at desc, scrap.post_id;
end;
$$;

alter function public.list_my_scrapped_posts() owner to postgres;

revoke all on function private.prepare_post_scrap() from public;

revoke all on function public.list_my_scrapped_posts() from public;
grant all on function public.list_my_scrapped_posts() to authenticated;

revoke maintain, references, trigger, truncate on table public.post_scraps from anon, authenticated;

grant references, trigger, truncate, maintain on table public.post_scraps to service_role;
grant select, insert, delete on table public.post_scraps to authenticated;

SET local check_function_bodies = off;

ALTER TABLE "private"."feed_sessions"
  ADD COLUMN "post_ids" uuid[] NOT NULL DEFAULT '{}'::uuid[];

ALTER TABLE "private"."feed_sessions"
  ADD COLUMN "rank_times" timestamp WITH time zone[] NOT NULL DEFAULT '{}'::timestamp WITH time zone[];

-- 이미 열린 세션의 순서를 옮긴다. 옮기지 않으면 배포 순간 피드를 보던 사람의 다음 페이지가 비어 끝난 것처럼 보인다.
-- 위의 ALTER TABLE이 커밋까지 `feed_sessions`를 잠그므로 옮기는 사이에 새 세션이 생기지 않는다.
UPDATE private.feed_sessions AS session
SET post_ids = ordered.post_ids,
  rank_times = ordered.rank_times
FROM (
  SELECT entry.session_id,
    array_agg(filled.post_id ORDER BY filled.position) AS post_ids,
    array_agg(filled.rank_time ORDER BY filled.position) AS rank_times
  FROM (SELECT DISTINCT session_id FROM private.feed_session_posts) AS entry
  CROSS JOIN LATERAL (
    -- 게시물이 지워져 빈 번호도 자리를 남긴다. 배열 번호가 페이지 토큰의 `after_position`과 맞아야 한다.
    -- 빈자리의 순위 시각은 쓰이지 않는다(접근 검사가 거른다).
    SELECT slot.position, existing.post_id, existing.rank_time
    FROM generate_series(
      1,
      (SELECT max(last_entry.position) FROM private.feed_session_posts AS last_entry
        WHERE last_entry.session_id = entry.session_id)
    ) AS slot(position)
    LEFT JOIN private.feed_session_posts AS existing
      ON existing.session_id = entry.session_id AND existing.position = slot.position
  ) AS filled
  GROUP BY entry.session_id
) AS ordered
WHERE ordered.session_id = session.id;

ALTER TABLE "private"."feed_sessions"
  ADD CONSTRAINT "feed_sessions_order_check" CHECK ((cardinality(post_ids) = cardinality(rank_times)));

CREATE OR REPLACE FUNCTION private.create_feed_session (
  p_profile_id bigint
)
  RETURNS uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  session_id uuid;
  epoch timestamptz := statement_timestamp();
  viewer_cohorts smallint[] := private.feed_profile_cohorts(p_profile_id);
  -- `viewer_cohorts` 중 승인된 재학생이 남아 있는 기수. 졸업생 타임라인은 이 기수와만 겹칠 수 있다.
  viewer_active_cohorts smallint[];
  -- 후보는 순위 순서의 배열이다. 배열 번호가 곧 순위(priority)이고, 출처는 1부터 매긴 번호로 둔다.
  candidate_post_ids uuid[];
  candidate_rank_times timestamptz[];
  candidate_sources integer[];
  candidate_total integer;
  -- 출처별 후보: `source_items`에 출처 번호 순, 같은 출처 안에서는 순위 순으로 이어 붙인 순위 목록.
  -- `source_next`는 그 출처에서 아직 배치하지 않은 첫 칸, `source_last`는 마지막 칸이다.
  -- 출처별 페이지 제한과 연속 제한. 개인은 4개·2개, 그룹은 10개·3개다.
  source_page_limits integer[];
  source_run_limits integer[];
  source_items integer[];
  source_next integer[];
  source_last integer[];
  source_total integer;
  -- frontier는 아직 한 번도 살펴보지 않은 첫 순위다. 그보다 앞인데 남아 있는 후보는 제한에 걸려
  -- 밀린 것이고, 그런 후보가 있는 출처를 `deferred`에 둔다.
  frontier integer := 1;
  deferred integer[] := '{}'::integer[];
  page_counts integer[];
  placed integer[];
  placed_count integer := 0;
  last_source integer;
  consecutive_count integer := 0;
  chosen integer;
  chosen_source integer;
  item_source integer;
  head integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('feed-session:' || p_profile_id::text, 0)
  );

  delete from private.feed_sessions
  where profile_id = p_profile_id and expires_at <= epoch;

  select session.id into session_id
  from private.feed_sessions as session
  where session.profile_id = p_profile_id
    and session.expires_at > epoch
    and session.created_at >= epoch - interval '5 seconds'
  order by session.created_at desc, session.id desc
  limit 1;

  if session_id is not null then
    return session_id;
  end if;

  with excess as (
    select session.id
    from private.feed_sessions as session
    where session.profile_id = p_profile_id
      and session.expires_at > epoch
    order by session.created_at desc, session.id desc
    offset 7
  )
  delete from private.feed_sessions as session
  using excess
  where session.id = excess.id;

  session_id := gen_random_uuid();

  viewer_active_cohorts := array(
    select candidate.cohort
    from unnest(viewer_cohorts) as candidate(cohort)
    where exists (
      select 1
      from public.profiles as student
      where student.type = 'student'
        and student.status = 'accepted'
        and student.deleted_at is null
        and student.cohort = candidate.cohort
    )
  );

  -- 접근 조건은 `can_access_feed_post()`를 집합 조건으로 옮긴 것이다. 후보마다 그 함수를 부르면
  -- security definer 호출 비용이 후보 수만큼 쌓인다. 두 조건이 같은 게시물을 고르는지는
  -- `integrated_feed.test.sql`이 확인한다. 아래의 "같은 종류 활동은 최신 하나" 조건은 접근이 아니라
  -- 피드 구성 규칙이라 그 함수에는 없다. 지난 활동도 직접 링크로는 열린다.
  --
  -- 생탐의 관련 기수 비교도 `feed_profile_cohorts()`를 타임라인 주인마다 부르지 않고, 주인의 기수가
  -- 보는 사람의 관련 기수에 드는지로 옮겨 쓴다.
  --
  -- `#업`·반응·댓글은 게시물마다 찾지 않고 있는 것만 먼저 모아 붙인다. 후보 대부분은 6시간이 지나 반응과
  -- 댓글을 세지 않는 글이라, 후보마다 하위 쿼리를 열면 빈 조회만 후보 수만큼 쌓인다.
  with recent_posts as materialized (
    select post.id, author.profile_id as author_id
    from public.posts as post
    join private.post_authors as author on author.post_id = post.id
    where post.published_at > epoch - interval '6 hours'
      and post.published_at <= epoch
  ),
  bumps as materialized (
    select event.post_id, max(event.effective_at) as effective_at
    from private.feed_bump_events as event
    where event.effective_at <= epoch
    group by event.post_id
  ),
  reactions as materialized (
    select event.post_id, sum(event.delta)::integer as total
    from recent_posts
    join private.post_reaction_count_events as event on event.post_id = recent_posts.id
    where event.occurred_at <= epoch
    group by event.post_id
  ),
  comments as materialized (
    select entry.post_id, count(*)::integer as total
    from recent_posts
    join public.post_comments as entry on entry.post_id = recent_posts.id
    join private.comment_authors as comment_author on comment_author.comment_id = entry.id
    where entry.depth = 0
      and entry.deleted_at is null
      and entry.created_at <= epoch
      and btrim(entry.body) <> '#업'
      and comment_author.profile_id <> recent_posts.author_id
    group by entry.post_id
  ),
  candidates as (
    select
      post.id as post_id,
      post.published_at,
      -- 6시간이 지났고 `#업`도 없는 게시물은 `feed_rank_time()`이 게시 시각을 그대로 돌려준다.
      -- 후보 대부분이 그런 지난 글이라 호출을 건너뛴다(search_path를 고정한 함수라 인라인되지 않는다).
      case
        when post.published_at <= epoch - interval '6 hours' and bump.effective_at is null
          then post.published_at
        else private.feed_rank_time(
          post.published_at,
          bump.effective_at,
          epoch,
          coalesce(reaction.total, 0),
          coalesce(comment.total, 0),
          post.kind = 'profile' and author.profile_id <> post.timeline_profile_id,
          post.activity_kind is not null
        )
      end as rank_time,
      post.kind <> 'group' as is_profile,
      case post.kind
        when 'group' then post.group_id::text
        else author.profile_id::text
      end as source_id
    from public.posts as post
    join private.post_authors as author on author.post_id = post.id
    left join public.profiles as timeline
      on timeline.id = post.timeline_profile_id
      and timeline.status = 'accepted'
      and timeline.deleted_at is null
    left join public.profiles as viewer
      on viewer.id = p_profile_id
      and viewer.status = 'accepted'
      and viewer.deleted_at is null
    left join bumps as bump on bump.post_id = post.id
    left join reactions as reaction on reaction.post_id = post.id
    left join comments as comment on comment.post_id = post.id
    where post.published_at is not null
      and post.published_at <= epoch
      and (
        (
          post.kind = 'group'
          and post.group_id in (
            select membership.group_id
            from public.group_memberships as membership
            join public.groups as group_record on group_record.id = membership.group_id
            where membership.profile_id = p_profile_id
          )
        )
        or (
          post.kind = 'profile'
          and post.visibility = 'public'
          and timeline.id is not null
          and (
            author.profile_id = post.timeline_profile_id
            or (
              (
                case timeline.type
                  when 'student' then timeline.cohort = any(viewer_cohorts)
                    or (timeline.is_returning_student and timeline.cohort + 1 = any(viewer_cohorts))
                  when 'alumni' then timeline.cohort = any(viewer_active_cohorts)
                    or (timeline.is_returning_student and timeline.cohort + 1 = any(viewer_active_cohorts))
                  else false
                end
              )
              and (viewer.gender is null or timeline.gender is null or viewer.gender = timeline.gender)
            )
          )
          and (
            post.activity_kind is null
            or post.timeline_profile_id = p_profile_id
            or timeline.type = 'teacher'
            or (
              viewer.cohort = timeline.cohort
              and (viewer.gender is null or timeline.gender is null or viewer.gender = timeline.gender)
            )
          )
          -- 같은 사람의 같은 종류 활동은 피드에 가장 최근 것 하나만 올린다(기능 명세 §6.1). 사진을
          -- 여러 번 바꾸면 지난 사진이 피드를 채운다. 타임라인에는 모두 남는다. 최신 활동을 가렸어도 지난
          -- 활동이 대신 떠오르지 않게 가리기와 무관하게 더 새로운 활동이 있는지만 본다.
          and (
            post.activity_kind is null
            or not exists (
              select 1
              from public.posts as newer
              where newer.timeline_profile_id = post.timeline_profile_id
                and newer.activity_kind = post.activity_kind
                and newer.published_at <= epoch
                and (newer.published_at, newer.id) > (post.published_at, post.id)
            )
          )
        )
      )
  ),
  numbered as (
    select
      candidate.*,
      row_number() over (
        order by candidate.rank_time desc, candidate.published_at desc, candidate.post_id desc
      )::integer as priority,
      dense_rank() over (
        order by candidate.is_profile, candidate.source_id
      )::integer as source_number
    from candidates as candidate
  ),
  slotted as (
    select
      numbered.*,
      row_number() over (
        order by numbered.source_number, numbered.priority
      )::integer as slot
    from numbered
  ),
  sources as (
    select
      slotted.source_number,
      bool_or(slotted.is_profile) as is_profile,
      min(slotted.slot)::integer as first_slot,
      max(slotted.slot)::integer as last_slot
    from slotted
    group by slotted.source_number
  )
  select
    (select array_agg(slotted.post_id order by slotted.priority) from slotted),
    (select array_agg(slotted.rank_time order by slotted.priority) from slotted),
    (select array_agg(slotted.source_number order by slotted.priority) from slotted),
    (select array_agg(slotted.priority order by slotted.slot) from slotted),
    (select array_agg(case when sources.is_profile then 4 else 10 end order by sources.source_number) from sources),
    (select array_agg(case when sources.is_profile then 2 else 3 end order by sources.source_number) from sources),
    (select array_agg(sources.first_slot order by sources.source_number) from sources),
    (select array_agg(sources.last_slot order by sources.source_number) from sources)
  into
    candidate_post_ids,
    candidate_rank_times,
    candidate_sources,
    source_items,
    source_page_limits,
    source_run_limits,
    source_next,
    source_last;

  candidate_total := coalesce(cardinality(candidate_post_ids), 0);
  if candidate_total = 0 then
    insert into private.feed_sessions (id, profile_id, feed_epoch, expires_at)
    values (session_id, p_profile_id, epoch, epoch + interval '24 hours');
    return session_id;
  end if;

  source_total := cardinality(source_next);
  placed := pg_catalog.array_fill(0, array[candidate_total]);

  -- 출처 제한(FEED_ALGORITHM.md §5): 자리마다 남은 후보 중 두 제한을 모두 만족하는 가장 높은
  -- 순위를 고르고, 없으면 남은 것 중 가장 높은 순위를 고른다. 남은 후보를 매번 처음부터 훑지
  -- 않는다. 같은 출처의 후보는 제한 결과가 같으므로 밀린 출처마다 맨 앞 하나만 보면 되고,
  -- 그런 출처는 몇 개뿐이다. 거기서 고를 수 없을 때만 frontier를 민다. 고르는 순서는 같고 일은
  -- 후보 수에 비례한다.
  while placed_count < candidate_total loop
    if placed_count % 20 = 0 then
      page_counts := pg_catalog.array_fill(0, array[source_total]);
    end if;

    chosen := null;

    foreach item_source in array deferred loop
      if page_counts[item_source] < source_page_limits[item_source]
        and not (
          item_source = last_source
          and consecutive_count >= source_run_limits[item_source]
        ) then
        head := source_items[source_next[item_source]];
        if chosen is null or head < chosen then
          chosen := head;
          chosen_source := item_source;
        end if;
      end if;
    end loop;

    -- 밀린 출처가 하나도 통과하지 못했다. frontier의 후보는 그들보다 순위가 낮으므로 이제 본다.
    -- 밀린 출처의 후보는 그 출처가 지금 제한에 걸려 있다는 뜻이라 그대로 지나친다.
    while chosen is null and frontier <= candidate_total loop
      item_source := candidate_sources[frontier];
      if item_source <> all(deferred) then
        if page_counts[item_source] < source_page_limits[item_source]
          and not (
            item_source = last_source
            and consecutive_count >= source_run_limits[item_source]
          ) then
          chosen := frontier;
          chosen_source := item_source;
        else
          deferred := deferred || item_source;
        end if;
      end if;
      frontier := frontier + 1;
    end loop;

    if chosen is null then
      -- 제한을 만족하는 후보가 없다. 남은 것 중 가장 높은 순위로 채운다.
      foreach item_source in array deferred loop
        head := source_items[source_next[item_source]];
        if chosen is null or head < chosen then
          chosen := head;
          chosen_source := item_source;
        end if;
      end loop;
    end if;

    placed_count := placed_count + 1;
    placed[placed_count] := chosen;
    source_next[chosen_source] := source_next[chosen_source] + 1;
    if chosen_source = any(deferred)
      and (
        source_next[chosen_source] > source_last[chosen_source]
        or source_items[source_next[chosen_source]] >= frontier
      ) then
      deferred := pg_catalog.array_remove(deferred, chosen_source);
    end if;

    page_counts[chosen_source] := page_counts[chosen_source] + 1;
    if chosen_source = last_source then
      consecutive_count := consecutive_count + 1;
    else
      last_source := chosen_source;
      consecutive_count := 1;
    end if;
  end loop;

  insert into private.feed_sessions (id, profile_id, feed_epoch, expires_at, post_ids, rank_times)
  select
    session_id,
    p_profile_id,
    epoch,
    epoch + interval '24 hours',
    array_agg(candidate_post_ids[slot.priority] order by slot.position),
    array_agg(candidate_rank_times[slot.priority] order by slot.position)
  from unnest(placed) with ordinality as slot(priority, position);

  return session_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.list_feed_posts (
  p_page_token uuid DEFAULT NULL::uuid
)
  RETURNS TABLE (
    feed_epoch          timestamp with time zone,
    next_page_token     uuid,
    feed_position       integer,
    rank_time           timestamp with time zone,
    post_id             uuid,
    kind                public.post_kind,
    body                text,
    title               text,
    author_identity     public.post_identity,
    author_pub_id       text,
    author_name         text,
    author_avatar_path  text,
    author_label        text,
    group_id            uuid,
    group_slug          text,
    group_name          text,
    category_name       text,
    timeline_pub_id     text,
    timeline_name       text,
    activity_kind       public.profile_media_activity_kind,
    activity_media_path text,
    visibility          public.post_visibility,
    published_at        timestamp with time zone,
    edited_at           timestamp with time zone,
    comment_count       integer,
    reaction_count      integer,
    top_reactions       public.post_reaction[],
    my_reaction         public.post_reaction,
    attachments         jsonb,
    is_author           boolean,
    mentions            jsonb
  )
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  caller_profile_id bigint := private.current_profile_id();
  target_session_id uuid;
  target_epoch timestamptz;
  page_after_position integer := 0;
  page_last_position integer;
  following_page_token uuid;
  selected_positions integer[] := '{}'::integer[];
  selected_post_ids uuid[] := '{}'::uuid[];
  selected_rank_times timestamptz[] := '{}'::timestamptz[];
  has_more boolean := false;
  session_post_ids uuid[];
  session_rank_times timestamptz[];
begin
  if auth.uid() is null or caller_profile_id is null then
    raise exception 'accepted profile required' using errcode = '42501';
  end if;

  if p_page_token is null then
    target_session_id := private.create_feed_session(caller_profile_id);
    select session.feed_epoch, session.post_ids, session.rank_times
    into target_epoch, session_post_ids, session_rank_times
    from private.feed_sessions as session
    where session.id = target_session_id;
  else
    select page.session_id, page.after_position, session.feed_epoch,
      session.post_ids, session.rank_times
    into target_session_id, page_after_position, target_epoch,
      session_post_ids, session_rank_times
    from private.feed_pages as page
    join private.feed_sessions as session on session.id = page.session_id
    where page.token = p_page_token
      and session.profile_id = caller_profile_id
      and session.expires_at > statement_timestamp();

    if target_session_id is null then
      raise exception 'feed page not found or expired' using errcode = '22023';
    end if;
  end if;

  -- 위치 순으로 읽다가 접근 가능한 20개와, 다음 페이지가 있는지 알려 줄 하나를 더 찾으면 멈춘다.
  -- 세션은 접근 가능한 게시물 전부를 담으므로 나머지까지 검사하면 그 비용이 페이지마다 든다. 세션을
  -- 만든 뒤 지워진 게시물도 배열에는 남아 있고, 접근 검사가 거른다.
  for entry_position in page_after_position + 1 .. cardinality(session_post_ids)
  loop
    continue when not private.can_access_feed_post(session_post_ids[entry_position], caller_profile_id);

    if cardinality(selected_positions) = 20 then
      has_more := true;
      exit;
    end if;

    selected_positions := selected_positions || entry_position;
    selected_post_ids := selected_post_ids || session_post_ids[entry_position];
    selected_rank_times := selected_rank_times || session_rank_times[entry_position];
  end loop;

  if has_more then
    page_last_position := selected_positions[cardinality(selected_positions)];

    insert into private.feed_pages (session_id, after_position)
    values (target_session_id, page_last_position)
    on conflict (session_id, after_position) do nothing;

    select page.token into following_page_token
    from private.feed_pages as page
    where page.session_id = target_session_id
      and page.after_position = page_last_position;
  end if;

  return query
  select
    target_epoch,
    following_page_token,
    selected.position,
    selected.rank_time,
    post.id,
    post.kind,
    post.body,
    post.title,
    post.author_identity,
    case when post.author_identity in ('identified', 'staff') then author_profile.pub_id end,
    case when post.author_identity in ('identified', 'staff') then author_profile.name end,
    case when post.author_identity in ('identified', 'staff') then author_profile.avatar_path end,
    case post.author_identity
      when 'identified' then author_profile.name
      when 'anonymous' then '익명'
      when 'staff' then '운영진'
    end,
    post.group_id,
    group_record.slug,
    group_record.name,
    category.name,
    timeline.pub_id,
    timeline.name,
    post.activity_kind,
    post.activity_media_path,
    post.visibility,
    post.published_at,
    post.edited_at,
    post.comment_count,
    reaction_summary.total,
    reaction_summary.top,
    mine.reaction,
    private.post_attachments_json(post.id),
    author.profile_id = caller_profile_id,
    private.post_mentions_json(post.id)
  from unnest(selected_positions, selected_post_ids, selected_rank_times)
    as selected(position, post_id, rank_time)
  join public.posts as post on post.id = selected.post_id
  join private.post_authors as author on author.post_id = post.id
  left join public.profiles as author_profile
    on (
      (post.author_identity = 'identified' and author_profile.id = post.display_author_profile_id)
      or (post.author_identity = 'staff' and author_profile.id = author.profile_id)
    )
    and author_profile.status = 'accepted'
    and author_profile.deleted_at is null
  left join public.groups as group_record on group_record.id = post.group_id
  left join public.group_categories as category on category.id = post.category_id
  left join public.profiles as timeline
    on timeline.id = post.timeline_profile_id
    and timeline.status = 'accepted'
    and timeline.deleted_at is null
  left join public.post_reactions as mine
    on mine.post_id = post.id and mine.profile_id = caller_profile_id
  left join lateral (
    select
      coalesce(sum(tally.n), 0)::integer as total,
      coalesce(
        array_agg(tally.reaction order by tally.n desc, tally.reaction)
          filter (where tally.rank <= 3),
        array[]::public.post_reaction[]
      ) as top
    from (
      select entry.reaction, count(*)::integer as n,
        row_number() over (order by count(*) desc, entry.reaction) as rank
      from public.post_reactions as entry
      where entry.post_id = post.id
      group by entry.reaction
    ) as tally
  ) as reaction_summary on true
  order by selected.position;
end;
$function$;


create or replace function private.notify_post_published()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  actor_profile_id bigint := private.current_profile_id();
  actor_profile public.profiles;
  actor_identity public.notification_actor_identity := new.author_identity::text::public.notification_actor_identity;
  created_notification_ids uuid[];
begin
  if new.published_at is null or (tg_op = 'UPDATE' and old.published_at is not null)
    or (new.kind = 'profile' and new.visibility = 'private') then
    return new;
  end if;
  if actor_profile_id is null then return new; end if;
  select profile.* into actor_profile
  from public.profiles as profile where profile.id = actor_profile_id;

  if new.kind = 'group' then
    -- `emit_notification()`을 멤버 수만큼 부르면 멤버가 많은 그룹의 게시가 그만큼 느려져 한 번에 넣는다.
    -- 규칙은 그 함수와 같다. event key가 이미 있으면 건너뛰고, 정지됐거나 탈퇴한 사람은 key만 남긴다.
    with recipients as materialized (
      select
        membership.profile_id,
        'group-post:' || new.id::text || ':recipient:' || membership.profile_id::text as event_key,
        gen_random_uuid() as notification_id,
        profile.deleted_at is null
          and not private.profile_suspended(membership.profile_id) as deliverable
      from public.group_memberships as membership
      join public.groups as group_record on group_record.id = membership.group_id
      join public.profiles as profile on profile.id = membership.profile_id
      where membership.group_id = new.group_id
        and membership.profile_id <> actor_profile_id
        and coalesce(membership.notification_level, group_record.default_notification_level) = 'all'
    ),
    claimed as (
      insert into private.notification_event_keys (event_key, notification_id)
      select recipients.event_key, case when recipients.deliverable then recipients.notification_id end
      from recipients
      on conflict do nothing
      returning event_key
    ),
    created as (
      insert into public.notifications (
        id, recipient_profile_id, kind, importance, category, actor_identity,
        actor_profile_id, actor_display_name, actor_avatar_path, group_id, post_id, title
      )
      select
        recipients.notification_id, recipients.profile_id, 'group_posted', 'low', 'group', actor_identity,
        case when actor_identity = 'identified' then actor_profile_id end,
        case actor_identity
          when 'identified' then coalesce(actor_profile.name, '탈퇴한 사용자')
          when 'anonymous' then '익명'
          else '운영진'
        end,
        case when actor_identity = 'identified' then actor_profile.avatar_path end,
        new.group_id, new.id, btrim(new.title)
      from recipients
      join claimed on claimed.event_key = recipients.event_key
      where recipients.deliverable
      returning id
    )
    select array_agg(created.id) into created_notification_ids from created;

    insert into private.notification_delivery_outbox (
      notification_id, recipient_profile_id, subscription_id, channel, notification_event_key
    )
    select
      notification.id, notification.recipient_profile_id, subscription.id, 'web_push',
      'group-post:' || new.id::text || ':recipient:' || notification.recipient_profile_id::text
    from public.notifications as notification
    join private.web_push_subscriptions as subscription
      on subscription.profile_id = notification.recipient_profile_id
      and subscription.gone_at is null
    where notification.id = any(created_notification_ids)
      and private.notification_push_allowed(
        notification, subscription.created_at, subscription.expiration_time
      )
    on conflict do nothing;
    -- 초안에 멘션을 넣고 나중에 게시하면 멘션 행은 이미 있고 새 INSERT가 없어 트리거가
    -- 돌지 않을 수 있다. 게시되는 이 순간이 그 알림의 유일한 자리다.
    perform private.emit_post_mention_notifications(new.id);
  elsif new.timeline_profile_id <> actor_profile_id then
    perform private.emit_notification(
      'timeline-post:' || new.id::text,
      new.timeline_profile_id, 'timeline_posted', 'normal', 'timeline', 'identified',
      actor_profile_id, coalesce(actor_profile.name, '탈퇴한 사용자'), actor_profile.avatar_path,
      '내 타임라인에 새 게시물이 등록되었습니다.', null, new.id, null,
      new.timeline_profile_id
    );
  end if;
  return new;
end;
$$;

CREATE INDEX conversation_members_conversation_idx ON public.conversation_members USING btree (conversation_id, profile_id);

ALTER TABLE "private"."feed_session_posts"
  DROP CONSTRAINT "feed_session_posts_post_id_fkey";

ALTER TABLE "private"."feed_session_posts"
  DROP CONSTRAINT "feed_session_posts_session_id_fkey";

DROP TABLE "private"."feed_session_posts";

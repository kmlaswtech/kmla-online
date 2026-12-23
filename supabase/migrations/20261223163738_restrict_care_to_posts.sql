SET local check_function_bodies = off;

CREATE OR REPLACE FUNCTION public.send_story_reaction (
  p_story_id bigint,
  p_reaction public.post_reaction
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  viewer_id bigint := private.story_audience_profile_id(p_story_id);
  sent_count integer;
begin
  if viewer_id is null then
    raise exception 'cannot react to an own story' using errcode = '42501';
  end if;

  if p_reaction::text = 'care' then
    raise exception 'unsupported story reaction' using errcode = '22023';
  end if;

  insert into public.story_views (story_id, profile_id)
  values (p_story_id, viewer_id)
  on conflict do nothing;

  -- 같은 사람이 동시에 보낸 반응이 상한을 함께 넘지 않도록 본 기록을 잠그고 센다.
  perform 1
  from public.story_views as seen
  where seen.story_id = p_story_id
    and seen.profile_id = viewer_id
  for update;

  select count(*)
  into sent_count
  from public.story_reactions as reaction
  where reaction.story_id = p_story_id
    and reaction.profile_id = viewer_id;

  if sent_count >= 30 then
    raise exception 'too many story reactions' using errcode = '54000';
  end if;

  insert into public.story_reactions (story_id, profile_id, reaction)
  values (p_story_id, viewer_id, p_reaction);
end;
$function$;

CREATE OR REPLACE FUNCTION public.set_message_reaction (
  p_message_id uuid,
  p_reaction   public.post_reaction DEFAULT NULL::public.post_reaction
)
  RETURNS TABLE (
    reactions   jsonb,
    my_reaction public.post_reaction
  )
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  caller_profile_id bigint := private.current_profile_id();
begin
  if caller_profile_id is null then
    raise exception 'accepted profile required'
      using errcode = '42501';
  end if;

  perform private.lock_actionable_message(caller_profile_id, p_message_id);

  if p_reaction::text = 'care' then
    raise exception 'unsupported message reaction' using errcode = '22023';
  end if;

  if p_reaction is null then
    delete from private.message_reactions as entry
    where entry.message_id = p_message_id
      and entry.profile_id = caller_profile_id;
  else
    insert into private.message_reactions (message_id, profile_id, reaction)
    values (p_message_id, caller_profile_id, p_reaction)
    on conflict (message_id, profile_id) do update
    set reaction = excluded.reaction,
      created_at = now();
  end if;

  return query
  select
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object('reaction', counted.reaction, 'count', counted.n)
          order by counted.n desc, counted.reaction
        )
        from (
          select entry.reaction, count(*)::integer as n
          from private.message_reactions as entry
          where entry.message_id = p_message_id
          group by entry.reaction
        ) as counted
      ),
      '[]'::jsonb
    ),
    p_reaction;
end;
$function$;

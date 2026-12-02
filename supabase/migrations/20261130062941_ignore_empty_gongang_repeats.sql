SET local check_function_bodies = off;

CREATE OR REPLACE FUNCTION private.prepare_utility_reservation()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SET search_path TO ''
  AS $function$
declare
  caller_profile_id bigint;
  caller_profile_name text;
  caller_avatar_path text;
  korea_today date;
  current_monday date;
  first_manager_date date;
  lock_key bigint;
begin
  if auth.uid() is null then
    raise exception 'authentication required'
      using errcode = '42501';
  end if;

  if new.repeat_request_id is not null then
    -- Only the review RPC can book on behalf of the original applicant.
    if current_user <> 'postgres' or not private.can_manage_gongang()
      or new.mode <> 'gongang' or not new.recurring
    then
      raise exception 'gongang repeat approval required' using errcode = '42501';
    end if;
  else
    select profile.id, profile.name, profile.avatar_path
    into caller_profile_id, caller_profile_name, caller_avatar_path
    from public.profiles as profile
    where profile.id = private.current_profile_id();

    if not found then
      raise exception 'accepted profile required'
        using errcode = '42501';
    end if;

    new.profile_id := caller_profile_id;
    new.applicant_name := caller_profile_name;
    new.avatar_path := caller_avatar_path;
  end if;

  new.detail := btrim(new.detail);
  new.recurring_until := null;

  if new.mode = 'karaoke' then
    new.location := null;
    new.recurring := false;
  elsif new.mode = 'gongang' and new.recurring and not private.can_manage_gongang() then
    raise exception 'gongang manager permission required' using errcode = '42501';
  end if;

  korea_today := (now() at time zone 'Asia/Seoul')::date;
  current_monday :=
    korea_today - (extract(isodow from korea_today)::integer - 1);

  if new.reservation_date < korea_today
    or (new.repeat_request_id is null and (new.reservation_date < current_monday
      or new.reservation_date > current_monday + 6))
  then
    raise exception 'utility reservations are limited to the current Korea week'
      using errcode = '22023';
  end if;

  lock_key :=
    pg_catalog.hashtextextended(
      pg_catalog.concat_ws(
        '|',
        new.mode,
        new.slot,
        coalesce(new.location, ''),
        extract(dow from new.reservation_date)::integer::text
      ),
      0
    );

  perform pg_catalog.pg_advisory_xact_lock(lock_key);

  if new.mode = 'gongang' and new.recurring then
    select min(case when schedule.recurring then greatest(schedule.schedule_date, new.reservation_date) else schedule.schedule_date end)
    into first_manager_date
    from public.gongang_schedule as schedule
    where schedule.reserved = true
      and schedule.slot = new.slot
      and schedule.location = new.location
      and (schedule.schedule_date >= new.reservation_date or schedule.recurring)
      and (schedule.recurring_until is null or schedule.recurring_until > new.reservation_date)
      and extract(dow from schedule.schedule_date)
        = extract(dow from new.reservation_date);

    if first_manager_date = new.reservation_date then
      raise exception 'reserved by gongang manager' using errcode = '23505';
    end if;
    new.recurring_until := first_manager_date;
  elsif new.mode = 'gongang' and exists (
    select 1
    from public.gongang_schedule as schedule
    where schedule.reserved = true
      and (schedule.schedule_date = new.reservation_date or (schedule.recurring
        and schedule.schedule_date <= new.reservation_date
        and (schedule.recurring_until is null or schedule.recurring_until > new.reservation_date)
        and extract(dow from schedule.schedule_date) = extract(dow from new.reservation_date)))
      and schedule.slot = new.slot
      and schedule.location = new.location
  ) then
    raise exception 'reserved by gongang manager'
      using errcode = '23505';
  end if;

  if exists (
    select 1
    from public.utility_reservations as reservation
    where reservation.mode = new.mode
      and reservation.slot = new.slot
      and reservation.location is not distinct from new.location
      and (
        (
          reservation.recurring = false
          and new.recurring = false
          and reservation.reservation_date = new.reservation_date
        )
        or
        (
          reservation.recurring = true
          and new.recurring = false
          and new.reservation_date >= reservation.reservation_date
          and (
            reservation.recurring_until is null
            or new.reservation_date < reservation.recurring_until
          )
          and extract(dow from new.reservation_date)
            = extract(dow from reservation.reservation_date)
        )
        or
        (
          reservation.recurring = false
          and new.recurring = true
          and reservation.reservation_date >= new.reservation_date
          and (
            new.recurring_until is null
            or reservation.reservation_date < new.recurring_until
          )
          and extract(dow from reservation.reservation_date)
            = extract(dow from new.reservation_date)
        )
        or
        (
          reservation.recurring = true
          and new.recurring = true
          and extract(dow from reservation.reservation_date)
            = extract(dow from new.reservation_date)
          and coalesce(reservation.recurring_until, 'infinity'::date)
            > greatest(new.reservation_date, reservation.reservation_date)
          and coalesce(new.recurring_until, 'infinity'::date)
            > reservation.reservation_date
        )
      )
  ) then
    raise exception 'reservation slot is already occupied'
      using errcode = '23505';
  end if;

  return new;
end;
$function$;

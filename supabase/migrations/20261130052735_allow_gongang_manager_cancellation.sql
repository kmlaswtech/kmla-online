SET local check_function_bodies = off;

CREATE OR REPLACE FUNCTION public.cancel_utility_reservation (
  p_reservation_id bigint,
  p_effective_date date   DEFAULT NULL::date
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  caller_profile_id bigint := private.current_profile_id();
  korea_today date;
  reservation public.utility_reservations%rowtype;
begin
  if caller_profile_id is null then
    raise exception 'accepted profile required'
      using errcode = '42501';
  end if;

  select target.*
  into reservation
  from public.utility_reservations as target
  where target.id = p_reservation_id
  for update;

  if not found or (reservation.profile_id <> caller_profile_id
      and not (reservation.mode = 'gongang' and private.can_manage_gongang())) then
    raise exception 'reservation not found'
      using errcode = '42501';
  end if;

  korea_today := (now() at time zone 'Asia/Seoul')::date;

  if reservation.recurring = false then
    if reservation.reservation_date < korea_today then
      raise exception 'past utility reservations cannot be cancelled'
        using errcode = '22023';
    end if;

    delete from public.utility_reservations
    where id = reservation.id;
    return;
  end if;

  if p_effective_date is null
    or p_effective_date < korea_today
    or p_effective_date < reservation.reservation_date
    or extract(dow from p_effective_date)
      <> extract(dow from reservation.reservation_date)
  then
    raise exception 'invalid recurring cancellation date'
      using errcode = '22023';
  end if;

  update public.utility_reservations
  set recurring_until = least(
    coalesce(recurring_until, p_effective_date),
    p_effective_date
  )
  where id = reservation.id;
end;
$function$;

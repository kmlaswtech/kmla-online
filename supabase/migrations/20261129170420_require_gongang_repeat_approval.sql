SET local check_function_bodies = off;

CREATE TABLE "public"."gongang_repeat_requests" (
  "reservation_id" bigint NOT NULL,
  "status"         text   NOT NULL DEFAULT 'pending'::text,
  CONSTRAINT "gongang_repeat_requests_pkey" PRIMARY KEY (reservation_id),
  CONSTRAINT "gongang_repeat_requests_status_check" CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text])))
);

ALTER TABLE "public"."gongang_repeat_requests"
  ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE "public"."gongang_repeat_requests" FROM "anon", "service_role";

ALTER TABLE "public"."utility_reservations"
  ADD COLUMN "repeat_request_id" bigint;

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
            > new.reservation_date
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

CREATE OR REPLACE FUNCTION public.request_gongang_repeat (
  p_date     date,
  p_slot     text,
  p_location text,
  p_detail   text
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
DECLARE
  first_reservation_id bigint;
BEGIN
  IF private.current_profile_id() IS NULL THEN
    RAISE EXCEPTION 'accepted profile required' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.utility_reservations (profile_id, mode, reservation_date, slot, location, detail, applicant_name)
    VALUES (0, 'gongang', p_date, p_slot, p_location, p_detail, '') RETURNING id INTO first_reservation_id;
  INSERT INTO public.gongang_repeat_requests (reservation_id) VALUES (first_reservation_id);
END;
$function$;

REVOKE ALL ON FUNCTION "public"."request_gongang_repeat"(date, text, text, text) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.review_gongang_repeat (
  p_reservation_id bigint,
  p_approve        boolean
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
DECLARE
  first_reservation public.utility_reservations%rowtype;
  applicant public.profiles%rowtype;
  korea_today date := (now() at time zone 'Asia/Seoul')::date;
BEGIN
  IF NOT private.can_manage_gongang() THEN
    RAISE EXCEPTION 'gongang manager permission required' USING ERRCODE = '42501';
  END IF;
  -- Cancellation locks the reservation first as well.
  SELECT * INTO first_reservation FROM public.utility_reservations WHERE id = p_reservation_id FOR UPDATE;
  UPDATE public.gongang_repeat_requests
    SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END
    WHERE reservation_id = first_reservation.id AND status = 'pending';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'gongang repeat request is no longer pending' USING ERRCODE = '22023';
  END IF;
  IF p_approve THEN
    SELECT * INTO applicant FROM public.profiles
      WHERE id = first_reservation.profile_id AND status = 'accepted' AND deleted_at IS NULL
        AND NOT private.profile_suspended(id);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'accepted profile required' USING ERRCODE = '42501';
    END IF;
    INSERT INTO public.utility_reservations (
      profile_id, mode, reservation_date, slot, location, detail, applicant_name, avatar_path, recurring, repeat_request_id
    ) VALUES (
      applicant.id, 'gongang',
      first_reservation.reservation_date + greatest(1, (korea_today - first_reservation.reservation_date + 6) / 7) * 7,
      first_reservation.slot, first_reservation.location, first_reservation.detail, applicant.name, applicant.avatar_path,
      true, first_reservation.id
    );
  END IF;
END;
$function$;

ALTER FUNCTION public.review_gongang_repeat(bigint, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION "public"."review_gongang_repeat"(bigint, boolean) FROM PUBLIC, "anon", "service_role";

ALTER TABLE "public"."gongang_repeat_requests"
  ADD CONSTRAINT "gongang_repeat_requests_reservation_id_fkey" FOREIGN KEY (reservation_id) REFERENCES public.utility_reservations(id) ON DELETE CASCADE;

ALTER TABLE "public"."utility_reservations"
  ADD CONSTRAINT "utility_reservations_repeat_request_id_fkey" FOREIGN KEY (repeat_request_id) REFERENCES public.gongang_repeat_requests(reservation_id) ON DELETE SET NULL;

CREATE POLICY "gongang_repeat_requests_select" ON "public"."gongang_repeat_requests"
  FOR SELECT
  TO "authenticated"
  USING ((( SELECT private.can_manage_gongang() AS can_manage_gongang) OR (EXISTS ( SELECT 1
   FROM public.utility_reservations reservation
  WHERE ((reservation.id = gongang_repeat_requests.reservation_id) AND (reservation.profile_id = ( SELECT private.current_profile_id() AS current_profile_id)))))));

GRANT EXECUTE ON FUNCTION "public"."request_gongang_repeat"(date, text, text, text) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."request_gongang_repeat"(date, text, text, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."request_gongang_repeat"(date, text, text, text) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."review_gongang_repeat"(bigint, boolean) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."review_gongang_repeat"(bigint, boolean) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."review_gongang_repeat"(bigint, boolean) TO "postgres";

REVOKE ALL ON TABLE "public"."gongang_repeat_requests" FROM "authenticated";

GRANT SELECT ON TABLE "public"."gongang_repeat_requests" TO "authenticated";

REVOKE ALL ON TABLE "public"."gongang_repeat_requests" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."gongang_repeat_requests" TO "postgres";

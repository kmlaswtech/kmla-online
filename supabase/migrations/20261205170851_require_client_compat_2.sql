SET local check_function_bodies = off;

CREATE OR REPLACE FUNCTION public.get_min_client_version()
  RETURNS integer
  LANGUAGE sql
  STABLE
  SET search_path TO ''
  AS $function$
  select 2;
$function$;

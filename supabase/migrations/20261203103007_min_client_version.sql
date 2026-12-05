SET local check_function_bodies = off;

CREATE OR REPLACE FUNCTION public.get_min_client_version()
  RETURNS integer
  LANGUAGE sql
  STABLE
  SET search_path TO ''
  AS $function$
  select 1;
$function$;

REVOKE ALL ON FUNCTION "public"."get_min_client_version"() FROM PUBLIC, "service_role";

GRANT EXECUTE ON FUNCTION "public"."get_min_client_version"() TO "anon", "authenticated";

REVOKE ALL ON FUNCTION "public"."get_min_client_version"() FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."get_min_client_version"() TO "postgres";

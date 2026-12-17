SET local check_function_bodies = off;

DROP FUNCTION "public"."admin_list_accepted_users"(text, integer, integer, boolean);

DROP FUNCTION "public"."admin_list_members"(text, integer, integer, boolean);

CREATE OR REPLACE FUNCTION public.admin_list_accepted_users (
  p_query         text    DEFAULT NULL::text,
  p_limit         integer DEFAULT 50,
  p_offset        integer DEFAULT 0,
  p_managers_only boolean DEFAULT false
)
  RETURNS TABLE (
    profile_id           bigint,
    pub_id               text,
    name                 text,
    profile_type         public.profile_type,
    cohort               smallint,
    department           text,
    has_gongang_manage   boolean,
    total_count          bigint,
    is_returning_student boolean
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  perform private.require_app_admin();
  if p_limit not between 1 and 200 or p_offset < 0 or p_managers_only is null then
    raise exception 'invalid pagination' using errcode = '22023';
  end if;

  return query
  select
    profile.id, profile.pub_id, profile.name, profile.type, profile.cohort,
    profile.department,
    exists (
      select 1
      from public.profile_permissions as permission
      where permission.profile_id = profile.id
        and permission.permission_key = 'gongang.manage'
    ),
    count(*) over (), profile.is_returning_student
  from public.profiles as profile
  where profile.status = 'accepted'
    and profile.deleted_at is null
    and (
      not p_managers_only
      or exists (
        select 1
        from public.profile_permissions as manager_permission
        where manager_permission.profile_id = profile.id
          and manager_permission.permission_key = 'gongang.manage'
      )
    )
    and (
      nullif(btrim(coalesce(p_query, '')), '') is null
      or profile.name ilike '%' || btrim(p_query) || '%'
      or profile.pub_id ilike '%' || btrim(p_query) || '%'
      or profile.cohort::text = btrim(p_query)
    )
  order by profile.name, profile.id
  limit p_limit
  offset p_offset;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."admin_list_accepted_users"(text, integer, integer, boolean) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.admin_list_members (
  p_query       text    DEFAULT NULL::text,
  p_limit       integer DEFAULT 50,
  p_offset      integer DEFAULT 0,
  p_admins_only boolean DEFAULT false
)
  RETURNS TABLE (
    profile_id           bigint,
    pub_id               text,
    name                 text,
    profile_type         public.profile_type,
    cohort               smallint,
    department           text,
    is_app_admin         boolean,
    is_self              boolean,
    total_count          bigint,
    is_returning_student boolean
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  perform private.require_app_admin();
  perform private.require_recent_password_auth();
  if p_limit not between 1 and 200 or p_offset < 0 or p_admins_only is null then
    raise exception 'invalid pagination' using errcode = '22023';
  end if;

  return query
  select
    profile.id, profile.pub_id, profile.name, profile.type, profile.cohort,
    profile.department, profile.role = 'admin', profile.auth_user_id = auth.uid(),
    count(*) over (), profile.is_returning_student
  from public.profiles as profile
  where profile.status = 'accepted'
    and profile.deleted_at is null
    and (not p_admins_only or profile.role = 'admin')
    and (
      nullif(btrim(coalesce(p_query, '')), '') is null
      or profile.name ilike '%' || btrim(p_query) || '%'
      or profile.pub_id ilike '%' || btrim(p_query) || '%'
      or profile.cohort::text = btrim(p_query)
    )
  order by (profile.role = 'admin') desc, profile.name, profile.id
  limit p_limit
  offset p_offset;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."admin_list_members"(text, integer, integer, boolean) FROM PUBLIC, "anon", "service_role";

GRANT EXECUTE ON FUNCTION "public"."admin_list_accepted_users"(text, integer, integer, boolean) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."admin_list_accepted_users"(text, integer, integer, boolean) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."admin_list_accepted_users"(text, integer, integer, boolean) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."admin_list_members"(text, integer, integer, boolean) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."admin_list_members"(text, integer, integer, boolean) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."admin_list_members"(text, integer, integer, boolean) TO "postgres";

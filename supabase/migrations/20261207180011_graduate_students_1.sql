SET local check_function_bodies = off;

ALTER TYPE "public"."notification_kind" ADD VALUE 'profile_graduated' AFTER 'group_kind_changed';


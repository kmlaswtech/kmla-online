SET local check_function_bodies = off;

ALTER TYPE "public"."notification_kind" ADD VALUE 'group_kind_changed' AFTER 'poked';


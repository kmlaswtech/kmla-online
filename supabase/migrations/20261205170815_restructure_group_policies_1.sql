SET local check_function_bodies = off;

DROP POLICY "group_memberships_join_open" ON "public"."group_memberships";

DROP POLICY "groups_select_visible" ON "public"."groups";

DROP TRIGGER "groups_notify_changed" ON "public"."groups";

DROP TRIGGER "profiles_sync_official_memberships" ON "public"."profiles";

DROP INDEX "public"."groups_discovery_idx";

DROP INDEX "public"."groups_search_name_trgm_idx";

ALTER TABLE "public"."group_memberships"
  DROP CONSTRAINT "group_memberships_content_push_requires_in_app";

ALTER TABLE "public"."group_memberships"
  DROP CONSTRAINT "group_memberships_new_post_push_requires_all";

DROP FUNCTION "private"."sync_student_official_memberships"();

DROP FUNCTION "public"."create_group"(public.group_kind, text, text, text, public.group_join_policy, public.group_identity_policy, public.group_posting_policy, boolean);

DROP FUNCTION "public"."discover_groups"(text, boolean, smallint, bigint, uuid, integer);

DROP FUNCTION "public"."get_group_invite_preview"(text);

DROP FUNCTION "public"."get_group_link_preview"(text);

DROP FUNCTION "public"."set_my_group_notification_preferences"(uuid, public.group_notification_level, boolean, boolean);

DROP FUNCTION "public"."update_group_settings"(uuid, text, text, public.group_join_policy, public.group_identity_policy, public.group_posting_policy, boolean);

-- 그룹 구성 개편(기능 명세 §7.1, §7.5, §7.16). 새 열을 먼저 만들고 기존 가입 정책과 알림 수준에서
-- 값을 옮긴 뒤, 옛 열과 enum 값을 지운다. 이 순서를 바꾸면 기존 값이 사라지거나 캐스트가 실패한다.

CREATE TYPE "public"."group_eligibility" AS ENUM (
  'everyone',
  'profile_types',
  'cohorts'
);

CREATE TYPE "public"."group_join_method" AS ENUM (
  'open',
  'approval'
);

CREATE TYPE "public"."group_visibility" AS ENUM (
  'public',
  'private'
);

ALTER TABLE "public"."groups"
  ADD COLUMN "visibility" public.group_visibility;

ALTER TABLE "public"."groups"
  ADD COLUMN "join_method" public.group_join_method;

ALTER TABLE "public"."groups"
  ADD COLUMN "audience_profile_types" public.profile_type[];

ALTER TABLE "public"."groups"
  ADD COLUMN "eligibility" public.group_eligibility;

ALTER TABLE "public"."groups"
  ADD COLUMN "eligible_profile_types" public.profile_type[];

ALTER TABLE "public"."groups"
  ADD COLUMN "eligible_cohorts" smallint[];

-- 기존 공식 그룹은 재학생 대상이다. 공개 그룹은 지금까지 찾고 가입하던 재학생·졸업생에게 공개하고,
-- 승인 가입과 초대 전용은 비공개 승인 가입이 된다.
UPDATE public.groups
SET eligibility = 'profile_types',
  eligible_profile_types = array['student']::public.profile_type[]
WHERE kind = 'official';

UPDATE public.groups
SET visibility = 'public',
  join_method = 'open',
  audience_profile_types = array['student', 'alumni']::public.profile_type[]
WHERE kind = 'unofficial' AND join_policy = 'open';

UPDATE public.groups
SET visibility = 'private',
  join_method = 'approval'
WHERE kind = 'unofficial' AND join_policy IN ('request', 'invite_only');

-- 졸업 예외가 없어졌다. 재학생 대상에서 벗어난 공식 그룹 멤버십을 소유자와 앱 관리자만 남기고
-- 지운다(앱 관리자는 ADR-0004). 일회성 정리라 알림은 보내지 않는다. 멤버 수는
-- `group_memberships_sync_count`가 맞춘다.
DELETE FROM public.group_memberships AS membership
USING public.groups AS group_record, public.profiles AS profile
WHERE membership.group_id = group_record.id
  AND profile.id = membership.profile_id
  AND group_record.kind = 'official'
  AND membership.role <> 'owner'
  AND NOT (
    profile.status = 'accepted'
    AND profile.deleted_at IS NULL
    AND (profile.type = 'student' OR profile.role = 'admin')
  );

-- 멤버 알림 수준은 비어 있으면 그룹의 알림 기본값(모두 `all`)을 따른다(§7.16). 기존 값은 받던 알림을
-- 지키지 않고 다음처럼 옮긴다. 본인이 확실히 고른 값만 남긴다. `none`과 공식 그룹의 `direct`(옛
-- 기본값이 `all`이었다)는 `direct`로 남기고, 나머지는 기본값을 따르게 비운다. 그룹별 Push 설정은
-- 이전하지 않는다.
ALTER TABLE "public"."group_memberships"
  ALTER COLUMN "notification_level" DROP NOT NULL;

UPDATE public.group_memberships AS membership
SET notification_level = NULL
FROM public.groups AS group_record
WHERE group_record.id = membership.group_id
  AND (
    (group_record.kind = 'official' AND membership.notification_level = 'all')
    OR (group_record.kind = 'unofficial' AND membership.notification_level IN ('all', 'direct'))
  );

UPDATE public.group_memberships
SET notification_level = 'direct'
WHERE notification_level = 'none';

ALTER TABLE "public"."group_memberships"
  ALTER COLUMN "notification_level" DROP DEFAULT;

ALTER TABLE "public"."group_memberships"
  DROP COLUMN "content_push_enabled";

ALTER TABLE "public"."group_memberships"
  DROP COLUMN "new_post_push_enabled";

ALTER TABLE "public"."groups"
  DROP COLUMN "join_policy";

DROP TYPE "public"."group_join_policy";

ALTER TYPE "public"."group_notification_level" RENAME TO "group_notification_level__pgdelta_replaced";

CREATE TYPE "public"."group_notification_level" AS ENUM (
  'direct',
  'all'
);

ALTER TABLE "public"."group_memberships"
  ALTER COLUMN "notification_level" TYPE "public"."group_notification_level" USING "notification_level"::text::"public"."group_notification_level";

DROP TYPE "public"."group_notification_level__pgdelta_replaced";

ALTER TABLE "public"."groups"
  ADD COLUMN "default_notification_level" public.group_notification_level NOT NULL DEFAULT 'all'::public.group_notification_level;

-- 앱 관리자는 모든 공식 그룹의 그룹 관리자다(ADR-0004). 알림 수준을 옮긴 뒤에 넣어 그룹 기본값을
-- 따르게 한다. 소유자는 그대로 둔다.
UPDATE public.group_memberships AS membership
SET role = 'admin'
FROM public.groups AS group_record, public.profiles AS profile
WHERE membership.group_id = group_record.id
  AND profile.id = membership.profile_id
  AND group_record.kind = 'official'
  AND profile.role = 'admin'
  AND membership.role IN ('manager', 'member');

INSERT INTO public.group_memberships (group_id, profile_id, role)
SELECT group_record.id, profile.id, 'admin'
FROM public.groups AS group_record
CROSS JOIN public.profiles AS profile
WHERE group_record.kind = 'official'
  AND profile.role = 'admin'
  AND profile.status = 'accepted'
  AND profile.deleted_at IS NULL
ON CONFLICT (group_id, profile_id) DO NOTHING;

-- 이 시점에는 가입할 때 수준을 채우는 옛 트리거가 아직 남아 있어 방금 넣은 행이 `all`이 된다.
-- 위의 이전 규칙(공식 그룹의 `all`은 기본값)대로 비운다. 트리거는 세 번째 migration이 지운다.
UPDATE public.group_memberships AS membership
SET notification_level = NULL
FROM public.groups AS group_record
WHERE membership.group_id = group_record.id
  AND group_record.kind = 'official'
  AND membership.notification_level = 'all';

ALTER TYPE "public"."notification_kind" ADD VALUE 'official_group_left' BEFORE 'group_policy_changed';


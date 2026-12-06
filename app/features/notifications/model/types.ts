import type { Database } from "~/shared/supabase/database.types";

type NotificationRow =
  Database["public"]["Functions"]["list_my_notifications"]["Returns"][number];

/**
 * 생성 타입은 RPC의 모든 열을 non-null로 적는다. 댓글 본문과 반응 종류는 해당 kind가 아니거나
 * 대상이 사라지면 실제로 null이 오므로 여기서 바로잡는다.
 */
export type NotificationItem = Omit<
  NotificationRow,
  "actor_avatar_path" | "comment_excerpt" | "reaction"
> & {
  actor_avatar_url: string | null;
  comment_excerpt: string | null;
  reaction: Database["public"]["Enums"]["post_reaction"] | null;
};
export type NotificationPreferences =
  Database["public"]["Functions"]["get_my_notification_preferences"]["Returns"][number];

export interface NotificationCursor {
  beforeId: string;
  beforeLastActivityAt: string;
}

export interface NotificationPage {
  items: NotificationItem[];
  nextCursor: NotificationCursor | null;
}

export type GroupNotificationLevel =
  Database["public"]["Enums"]["group_notification_level"];

/**
 * 그룹 하나의 알림 수준(§7.16). 한 수준이 인앱과 Push를 함께 정한다. `level`이 `null`이면 멤버가
 * 고르지 않아 그룹의 알림 기본값(`defaultLevel`)을 따른다. 기본값이 바뀌면 함께 바뀐다(§7.14).
 */
export interface GroupNotificationPreference {
  groupId: string;
  groupName: string;
  defaultLevel: GroupNotificationLevel;
  level: GroupNotificationLevel | null;
}

/** 차단한 알림 권한을 되돌리는 설정이 있는 곳. 기기와 설치 여부마다 다르다. */
export type PermissionHelpPlatform =
  | "ios-app"
  | "android-app"
  | "android-browser"
  | "desktop-app"
  | "desktop-browser";

export type PushSupport =
  | { state: "unsupported" }
  | { state: "unconfigured" }
  | { state: "ios-browser" }
  | {
      state: "available";
      permission: NotificationPermission;
      subscribed: boolean;
    };

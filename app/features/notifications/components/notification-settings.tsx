import {
  BellOffIcon,
  BellRingIcon,
  CalendarClockIcon,
  EyeOffIcon,
  MessageCircleIcon,
  PenLineIcon,
  PointerIcon,
  ShieldCheckIcon,
  SmartphoneIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { useFetcher, useFetchers } from "react-router";
import { toast } from "~/shared/lib/toast";

import { PageHeader } from "~/features/app-shell";
import { GroupNotificationFields } from "~/features/notifications/components/group-notification-dialog";
import {
  disableWebPush,
  enableWebPush,
  getPermissionHelpPlatform,
  getPushSupport,
  watchNotificationPermission,
} from "~/features/notifications/data/push";
import { isDefaultGroupNotificationPreference } from "~/features/notifications/model/notifications";
import type {
  GroupNotificationLevel,
  GroupNotificationPreference,
  NotificationPreferences,
  PermissionHelpPlatform,
  PushSupport,
} from "~/features/notifications/model/types";
import { Deferred } from "~/shared/components/deferred";
import { Badge } from "~/shared/ui/badge";
import { PendingRegion, Skeleton } from "~/shared/ui/skeleton";
import { Spinner } from "~/shared/ui/spinner";
import { Switch } from "~/shared/ui/switch";
import { cn } from "~/shared/lib/utils";

const PREFERENCE_ROWS = [
  [
    "content_push_enabled",
    MessageCircleIcon,
    "댓글 · 답글",
    "내 게시물에 달린 댓글, 내 댓글에 달린 답글",
  ],
  [
    "timeline_push_enabled",
    PenLineIcon,
    "내 타임라인",
    "다른 사람이 내 타임라인에 남긴 게시물",
  ],
  [
    "group_push_enabled",
    UsersIcon,
    "그룹 운영 소식",
    "가입 요청과 승인, 역할과 그룹 정책 변경",
  ],
  [
    "account_push_enabled",
    ShieldCheckIcon,
    "계정 · 권한",
    "가입 승인과 관리 권한 변경",
  ],
  [
    "school_push_enabled",
    CalendarClockIcon,
    "학교 기능",
    "공강 예약 등 학교 부가 기능 소식",
  ],
  [
    "poke_push_enabled",
    PointerIcon,
    "콕 찌르기",
    "다른 회원이 나를 콕 찔렀을 때",
  ],
] as const satisfies readonly (readonly [
  keyof NotificationPreferences,
  LucideIcon,
  string,
  string,
])[];

/** 웹은 브라우저·OS 설정 화면을 직접 열 수 없어, 차단을 풀 경로를 기기에 맞춰 글로 안내한다. */
const PERMISSION_HELP: Record<PermissionHelpPlatform, string> = {
  "android-browser":
    "주소창 왼쪽 아이콘을 눌러 권한 → 알림을 허용으로 바꿔 주세요.",
  "android-app":
    "홈 화면의 앱 아이콘을 길게 눌러 앱 정보 → 알림에서 허용해 주세요.",
  "ios-app": "설정 앱 → 알림 → KMLA Online에서 알림 허용을 켜 주세요.",
  "desktop-browser":
    "주소창 왼쪽 아이콘을 눌러 사이트 설정에서 알림을 허용으로 바꿔 주세요.",
  "desktop-app": "창 오른쪽 위 ⋮ 메뉴 → 앱 정보에서 알림을 허용해 주세요.",
};

type PushTone = "on" | "off" | "blocked";
interface SettingsActionResult {
  saved?: boolean;
  error?: string;
}

/** Web Push 상태 일곱 갈래(확인 실패 포함)를 배지 문구·설명·색으로 한 곳에서 푼다. JSX 삼항으로 엮으면 읽히지 않는다. */
function describePush(
  support: PushSupport | null,
  pending: boolean,
): { label: string; tone: PushTone; message: string } {
  if (support === null) {
    return {
      label: "확인 실패",
      tone: "off",
      message:
        "이 기기의 알림 상태를 확인하지 못했습니다. 잠시 후 다시 열어 주세요.",
    };
  }
  if (pending) {
    return {
      label: "변경 중",
      tone: "off",
      message: "기기 알림 설정을 변경하고 있습니다.",
    };
  }

  switch (support.state) {
    case "ios-browser":
      return {
        label: "설치 필요",
        tone: "off",
        message:
          "iPhone과 iPad에서는 홈 화면에 설치한 앱에서 알림을 켤 수 있습니다.",
      };
    case "unconfigured":
      return {
        label: "사용 불가",
        tone: "off",
        message: "현재 기기 알림을 사용할 수 없습니다.",
      };
    case "unsupported":
      return {
        label: "사용 불가",
        tone: "off",
        message: "이 브라우저에서는 기기 알림을 사용할 수 없습니다.",
      };
    default:
      if (support.permission === "denied") {
        return {
          label: "차단됨",
          tone: "blocked",
          message: "이 기기에서 알림이 차단되어 있습니다.",
        };
      }
      return support.subscribed
        ? {
            label: "켜짐",
            tone: "on",
            message: "이 기기에서 새 소식을 받을 수 있습니다.",
          }
        : {
            label: "꺼짐",
            tone: "off",
            message: "중요한 새 소식을 앱을 열지 않아도 받을 수 있습니다.",
          };
  }
}

/**
 * 지금 설정이 실제로 뜻하는 바를 한 문장으로 돌려준다. 규칙을 설명하는 대신 스위치와 함께 바뀌는 결과를 보여준다.
 * 목록을 대시 뒤에 두는 것은 마지막 항목에 따라 을/를이 갈려 문장으로 잇기 어색하기 때문이다.
 */
function summarizeDelivery(
  pushEnabled: boolean,
  preferences: NotificationPreferences,
): { headline: string; detail?: string } {
  if (!pushEnabled) {
    return {
      headline: "이 기기로 오는 기기 알림이 없습니다.",
    };
  }

  const enabled = PREFERENCE_ROWS.filter(([key]) => preferences[key]);

  if (enabled.length === 0) {
    return {
      headline: "이 기기로 운영 조치 기기 알림만 받습니다.",
      detail: "그 밖의 알림은 앱 알림함에서 확인합니다.",
    };
  }

  if (enabled.length === PREFERENCE_ROWS.length) {
    return {
      headline: "이 기기로 받는 알림 — 모든 유형",
      detail: "반응(좋아요 등)은 기기 알림 없이 앱 알림함에만 표시됩니다.",
    };
  }

  return {
    headline: `이 기기로 받는 알림 — ${enabled.map(([, , title]) => title).join(", ")}`,
    detail: "그 밖의 알림은 앱 알림함에서만 확인합니다.",
  };
}

function SettingsSection({
  title,
  description,
  footnote,
  children,
}: {
  title: string;
  description?: string;
  footnote?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section>
      <div className="mb-2 px-1">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold">{title}</h2>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">{description}</p>
      </div>

      <div className="divide-y overflow-hidden rounded-xl border bg-card">
        {children}
      </div>

      {footnote ? (
        <p className="px-1 pt-2 text-xs text-muted-foreground">{footnote}</p>
      ) : null}
    </section>
  );
}

function GroupPreferenceRow({
  preference,
  disabled,
}: {
  preference: GroupNotificationPreference;
  disabled: boolean;
}) {
  const fetcher = useFetcher<SettingsActionResult>();
  const submittedLevel = fetcher.formData?.get("level");
  const level =
    submittedLevel === "none" ||
    submittedLevel === "direct" ||
    submittedLevel === "all"
      ? submittedLevel
      : preference.level;
  const newPostPushEnabled = fetcher.formData
    ? fetcher.formData.get("newPostPushEnabled") === "true"
    : preference.newPostPushEnabled;
  const contentPushEnabled = fetcher.formData
    ? fetcher.formData.get("contentPushEnabled") === "true"
    : preference.contentPushEnabled;

  const save = (
    nextLevel: GroupNotificationLevel,
    nextContentPushEnabled: boolean,
    nextNewPostPushEnabled: boolean,
  ) => {
    void fetcher.submit(
      {
        intent: "group-preferences",
        groupId: preference.groupId,
        level: nextLevel,
        contentPushEnabled: String(nextContentPushEnabled),
        newPostPushEnabled: String(nextNewPostPushEnabled),
      },
      { method: "post" },
    );
  };

  return (
    <div className="px-4 py-3">
      <GroupNotificationFields
        label={
          <p className="min-w-0 truncate text-sm font-medium">
            {preference.groupName}
          </p>
        }
        groupName={preference.groupName}
        level={level}
        contentPushEnabled={contentPushEnabled}
        newPostPushEnabled={newPostPushEnabled}
        pending={disabled || fetcher.state !== "idle"}
        onChange={save}
      />
      {fetcher.data?.error ? (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {fetcher.data.error}
        </p>
      ) : null}
    </div>
  );
}

/** 서버 RPC까지 거치는 기기 상태 확인을 기다리는 동안 Push 카드 자리를 잡아 둔다. */
function PushCardSkeleton() {
  return (
    <PendingRegion
      label="이 기기의 알림 상태를"
      className="overflow-hidden rounded-xl border bg-card"
    >
      <div className="flex items-start gap-3 p-4">
        <Skeleton className="size-10 shrink-0 rounded-xl" />
        <div className="flex min-w-0 flex-1 flex-col gap-2 pt-0.5">
          <Skeleton className="h-4 w-36" />
          <Skeleton className="h-3.5 w-full max-w-64" />
        </div>
      </div>
      <div className="flex flex-col gap-1.5 border-t bg-muted/30 px-4 py-3">
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-3 w-full max-w-72" />
      </div>
    </PendingRegion>
  );
}

/** 이 기기의 Web Push 카드. `null`은 기기 상태를 확인하지 못한 경우다. */
function PushCard({
  initialPushSupport,
  preferences,
  pushPending,
  setPushPending,
  disabled,
}: {
  initialPushSupport: PushSupport | null;
  preferences: NotificationPreferences;
  pushPending: boolean;
  setPushPending: (pending: boolean) => void;
  disabled: boolean;
}) {
  const [pushState, setPushState] = useState({
    source: initialPushSupport,
    value: initialPushSupport,
  });

  let currentPushState = pushState;
  if (currentPushState.source !== initialPushSupport) {
    currentPushState = {
      source: initialPushSupport,
      value: initialPushSupport,
    };
    setPushState(currentPushState);
  }
  const pushSupport = currentPushState.value;

  const togglePush = async () => {
    setPushPending(true);
    try {
      if (pushSupport?.state === "available" && pushSupport.subscribed) {
        await disableWebPush();
        setPushState({
          source: initialPushSupport,
          value: { ...pushSupport, subscribed: false },
        });
      } else {
        const next = await enableWebPush();
        setPushState({ source: initialPushSupport, value: next });
        // 권한 창을 닫기만 하면 스위치가 그대로라 탭이 씹힌 것처럼 보인다.
        if (next.state === "available" && next.permission === "default") {
          toast("알림 권한이 허용되지 않았습니다. 다시 눌러 허용해 주세요.");
        }
      }
    } catch (error) {
      console.error("Failed to update Web Push subscription", error);
      toast.error(
        "알림 설정을 변경하지 못했습니다. 잠시 후 다시 시도해 주세요.",
      );
      setPushState({
        source: initialPushSupport,
        value: await getPushSupport(),
      });
    } finally {
      setPushPending(false);
    }
  };

  const pushEnabled =
    pushSupport?.state === "available" && pushSupport.subscribed;
  const pushBlocked =
    pushSupport?.state === "available" && pushSupport.permission === "denied";

  const recheckPush = useEffectEvent(async () => {
    const value = await getPushSupport();
    setPushState({ source: initialPushSupport, value });
  });

  // 차단은 앱에서 풀 수 없다. 사용자가 설정에서 풀고 돌아오면 새로고침 없이 스위치를 되살린다.
  useEffect(() => {
    if (!pushBlocked) return;
    return watchNotificationPermission(() => void recheckPush());
  }, [pushBlocked]);

  const push = describePush(pushSupport, pushPending);
  const summary = summarizeDelivery(pushEnabled, preferences);

  return (
    <section className="overflow-hidden rounded-xl border bg-card">
      <div className="flex items-start gap-3 p-4">
        <span
          className={cn(
            "flex size-10 shrink-0 items-center justify-center rounded-xl",
            pushEnabled
              ? "bg-primary/10 text-primary"
              : push.tone === "blocked"
                ? "bg-destructive/10 text-destructive"
                : "bg-muted text-muted-foreground",
          )}
        >
          {pushEnabled ? <BellRingIcon /> : <BellOffIcon />}
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-semibold">이 기기의 알림</h2>
            <Badge
              variant={
                push.tone === "on"
                  ? "default"
                  : push.tone === "blocked"
                    ? "destructive"
                    : "secondary"
              }
            >
              {push.label}
            </Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground" aria-live="polite">
            {push.message}
          </p>
        </div>

        {pushSupport?.state === "available" &&
        pushSupport.permission !== "denied" ? (
          <div className="flex min-w-8 items-center justify-end gap-2">
            {pushPending ? (
              <Spinner aria-label="기기 알림 설정 변경 중" />
            ) : null}
            <Switch
              aria-label="이 기기의 알림"
              checked={pushEnabled}
              disabled={disabled}
              onCheckedChange={() => void togglePush()}
            />
          </div>
        ) : null}
      </div>

      <div className="border-t bg-muted/30 px-4 py-3">
        <p className="text-sm font-medium">{summary.headline}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{summary.detail}</p>
      </div>

      {pushBlocked ? (
        <div className="border-t bg-muted/30 px-4 py-3 text-sm">
          <p>{PERMISSION_HELP[getPermissionHelpPlatform()]}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            허용한 뒤 이 화면으로 돌아오면 자동으로 다시 확인합니다.
          </p>
        </div>
      ) : null}

      {pushSupport?.state === "ios-browser" ? (
        <div className="flex gap-2 border-t bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
          <SmartphoneIcon className="mt-0.5 size-4 shrink-0" />
          Safari 공유 메뉴에서 ‘홈 화면에 추가’를 선택한 뒤 설치된 앱을 열어
          주세요.
        </div>
      ) : null}
    </section>
  );
}

/** `알림에 메시지 내용 가리기`(기능 명세 §15.2, §13.17). 다른 유형별 설정과 따로 저장한다. */
function MessagePreviewSection({
  initialHidden,
  disabled,
}: {
  initialHidden: boolean;
  disabled: boolean;
}) {
  const fetcher = useFetcher<SettingsActionResult>();
  const hidden = fetcher.formData
    ? fetcher.formData.get("hidden") === "true"
    : initialHidden;

  return (
    <SettingsSection
      title="메시지"
      footnote="잠금 화면에서만 내용을 가리려면 기기 설정의 알림 미리보기를 사용해 주세요."
    >
      <div className="flex items-center gap-3 px-4 py-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <EyeOffIcon className="size-4.5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">알림에 메시지 내용 가리기</p>
          <p className="text-xs text-muted-foreground">
            켜면 새 메시지 기기 알림에 내용 대신 새 메시지가 있다는 안내만
            보입니다. 계정의 모든 기기에 적용됩니다.
          </p>
        </div>
        <Switch
          aria-label="알림에 메시지 내용 가리기"
          checked={hidden}
          disabled={disabled}
          onCheckedChange={(checked) =>
            void fetcher.submit(
              { intent: "message-preview", hidden: String(checked) },
              { method: "post" },
            )
          }
        />
      </div>
      {fetcher.data?.error ? (
        <p role="alert" className="px-4 py-3 text-xs text-destructive">
          {fetcher.data.error}
        </p>
      ) : null}
    </SettingsSection>
  );
}

export function NotificationSettings({
  initialPreferences,
  pushSupport,
  groupPreferences,
}: {
  initialPreferences: NotificationPreferences;
  /** 기기 상태 확인은 Push 카드에서만 기다린다. `null`은 확인 실패. */
  pushSupport: PushSupport | null | Promise<PushSupport | null>;
  groupPreferences: GroupNotificationPreference[];
}) {
  const [pushPending, setPushPending] = useState(false);
  const fetcher = useFetcher<SettingsActionResult>();
  const activeFetchers = useFetchers();

  // 화면에 들어온 순간 "기본값이 아니던" 그룹을 기억한다. 여기서 다시 기본값으로 돌려도
  // 행이 발밑에서 사라지지 않아야 방금 무엇을 바꿨는지 확인할 수 있다.
  const [pinnedGroupIds] = useState(
    () =>
      new Set(
        groupPreferences
          .filter((item) => !isDefaultGroupNotificationPreference(item))
          .map((item) => item.groupId),
      ),
  );

  const preferences = fetcher.formData
    ? {
        account_push_enabled:
          fetcher.formData.get("account_push_enabled") === "true",
        content_push_enabled:
          fetcher.formData.get("content_push_enabled") === "true",
        group_push_enabled:
          fetcher.formData.get("group_push_enabled") === "true",
        school_push_enabled:
          fetcher.formData.get("school_push_enabled") === "true",
        timeline_push_enabled:
          fetcher.formData.get("timeline_push_enabled") === "true",
        poke_push_enabled: fetcher.formData.get("poke_push_enabled") === "true",
        message_preview_hidden: initialPreferences.message_preview_hidden,
      }
    : initialPreferences;

  const savePreferences = (next: NotificationPreferences) => {
    void fetcher.submit(
      {
        intent: "preferences",
        ...Object.fromEntries(
          Object.entries(next).map(([key, value]) => [key, String(value)]),
        ),
      },
      { method: "post" },
    );
  };

  const preferencePending = activeFetchers.some(
    (item) =>
      item.state !== "idle" &&
      (item.formData?.get("intent") === "preferences" ||
        item.formData?.get("intent") === "group-preferences" ||
        item.formData?.get("intent") === "message-preview"),
  );
  const settingsPending = pushPending || preferencePending;
  const adjustedGroups = groupPreferences.filter(
    (item) =>
      pinnedGroupIds.has(item.groupId) ||
      !isDefaultGroupNotificationPreference(item),
  );

  return (
    <>
      <PageHeader title="알림 설정" back="/settings" />
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-4 md:p-0">
        <h1 className="hidden text-2xl font-semibold md:block">알림 설정</h1>

        <Deferred value={pushSupport} fallback={<PushCardSkeleton />}>
          {(support) => (
            <PushCard
              initialPushSupport={support}
              preferences={preferences}
              pushPending={pushPending}
              setPushPending={setPushPending}
              disabled={settingsPending}
            />
          )}
        </Deferred>

        <SettingsSection title="종류별 기기 알림">
          {PREFERENCE_ROWS.map(([key, Icon, title, description]) => (
            <div key={key} className="flex items-center gap-3 px-4 py-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                <Icon className="size-4.5" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{title}</p>
                <p className="text-xs text-muted-foreground">{description}</p>
                {!preferences[key] ? (
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    앱 알림함에서는 계속 확인할 수 있습니다.
                  </p>
                ) : null}
              </div>
              <Switch
                aria-label={title}
                checked={preferences[key]}
                disabled={settingsPending}
                onCheckedChange={(checked) =>
                  savePreferences({ ...preferences, [key]: checked })
                }
              />
            </div>
          ))}
          {fetcher.data?.error ? (
            <p role="alert" className="px-4 py-3 text-xs text-destructive">
              {fetcher.data.error}
            </p>
          ) : null}
        </SettingsSection>

        <MessagePreviewSection
          initialHidden={initialPreferences.message_preview_hidden}
          disabled={settingsPending}
        />

        <SettingsSection
          title="그룹별 알림"
          description="기본값을 바꾼 그룹만 보입니다. 그룹 화면의 ⋯ 메뉴에서 그룹마다 바꿀 수 있습니다."
          footnote="앱 알림함과 기기 알림을 각각 설정할 수 있습니다."
        >
          {adjustedGroups.length > 0 ? (
            adjustedGroups.map((preference) => (
              <GroupPreferenceRow
                key={preference.groupId}
                preference={preference}
                disabled={settingsPending}
              />
            ))
          ) : (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">
              모든 그룹이 기본 설정입니다.
            </p>
          )}
        </SettingsSection>
      </div>
    </>
  );
}

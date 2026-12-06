import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { toast } from "~/shared/lib/toast";

import { updateGroupNotificationLevel } from "~/features/notifications/data/mutations";
import { getMyGroupNotificationPreference } from "~/features/notifications/data/queries";
import type {
  GroupNotificationLevel,
  GroupNotificationPreference,
} from "~/features/notifications/model/types";
import { Button } from "~/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/shared/ui/dialog";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/shared/ui/select";
import { Spinner } from "~/shared/ui/spinner";

/**
 * 라벨은 트리거의 좁은 폭용, 설명은 고르는 순간 범위를 알리는 용. 한 수준이 앱 알림함과 기기 알림을
 * 함께 정한다(§7.16). 그룹 콘텐츠를 모두 끄는 수준은 없다 — 댓글 Push는 유형별 설정으로 끈다.
 */
const GROUP_LEVELS = [
  ["all", "전체", "새 게시물과 나와 직접 관련된 활동을 앱과 기기로 받습니다."],
  [
    "direct",
    "직접 관련",
    "내 글의 댓글, 내 댓글의 답글, 멘션만 앱과 기기로 받습니다.",
  ],
] as const satisfies readonly (readonly [
  GroupNotificationLevel,
  string,
  string,
])[];

/** `Select.Value`는 `items`가 없으면 라벨 대신 값(`direct`)을 그려 한 컨트롤 안에서 언어가 갈린다. */
const GROUP_LEVEL_LABEL: Record<GroupNotificationLevel, string> = {
  all: "전체",
  direct: "직접 관련",
};

/** 멤버가 고르지 않아 그룹 기본값을 따르는 상태의 선택지 값. 저장할 때는 `null`이다. */
const DEFAULT_VALUE = "default";

/**
 * 그룹 하나의 알림 수준. 설정 화면 행과 그룹 다이얼로그가 같은 컨트롤을 쓰려고 공유한다. 저장은 부르는 쪽 몫이다.
 * `level`이 `null`이면 그룹의 알림 기본값을 따르며, 선택지에 지금 기본값을 함께 보여 준다(§7.16).
 */
export function GroupNotificationFields({
  label,
  groupName,
  level,
  defaultLevel,
  pending,
  onChange,
}: {
  /** 왼쪽에 놓을 것. 설정 화면은 그룹 이름을, 다이얼로그는 항목 이름을 넘긴다. */
  label: ReactNode;
  groupName: string;
  level: GroupNotificationLevel | null;
  defaultLevel: GroupNotificationLevel;
  pending: boolean;
  onChange: (level: GroupNotificationLevel | null) => void;
}) {
  const defaultLabel = `기본값(${GROUP_LEVEL_LABEL[defaultLevel]})`;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-4">
        {label}
        <Select
          value={level ?? DEFAULT_VALUE}
          items={{ [DEFAULT_VALUE]: defaultLabel, ...GROUP_LEVEL_LABEL }}
          disabled={pending}
          onValueChange={(value) => {
            if (value === DEFAULT_VALUE) onChange(null);
            else if (value === "direct" || value === "all") onChange(value);
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-32"
            aria-label={`${groupName} 알림 수준`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent
            align="end"
            alignItemWithTrigger={false}
            className="w-auto min-w-72"
          >
            <SelectGroup>
              <SelectItem value={DEFAULT_VALUE}>
                <span className="flex flex-col gap-0.5 py-0.5">
                  <span className="text-sm font-medium">{defaultLabel}</span>
                  <span className="text-xs text-muted-foreground">
                    그룹 운영진이 정한 기본값을 따릅니다. 기본값이 바뀌면 함께
                    바뀝니다.
                  </span>
                </span>
              </SelectItem>
              {GROUP_LEVELS.map(([value, optionLabel, description]) => (
                <SelectItem key={value} value={value}>
                  <span className="flex flex-col gap-0.5 py-0.5">
                    <span className="text-sm font-medium">{optionLabel}</span>
                    <span className="text-xs text-muted-foreground">
                      {description}
                    </span>
                  </span>
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

/**
 * 그룹 화면의 ⋯ 메뉴에서 여는 알림 다이얼로그. 값은 열릴 때만 읽는다(그룹 상세 loader에 얹으면 안 여는 방문도 왕복한다).
 */
export function GroupNotificationDialog({
  groupId,
  groupName,
  open,
  onOpenChange,
}: {
  groupId: string;
  groupName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  // 어느 그룹의 값인지를 함께 들고 있으면 로딩 여부를 파생시킬 수 있다. 이펙트 본문에서
  // `setLoading(true)`를 부르면 열자마자 렌더가 한 번 더 도는 데다 lint도 막는다.
  const [loaded, setLoaded] = useState<{
    groupId: string;
    preference: GroupNotificationPreference | null;
  } | null>(null);
  const [pending, setPending] = useState(false);

  const changeOpen = (nextOpen: boolean) => {
    if (pending) return;
    if (!nextOpen) setLoaded(null);
    onOpenChange(nextOpen);
  };

  useEffect(() => {
    if (!open) return;

    let active = true;
    getMyGroupNotificationPreference(groupId)
      .then((preference) => {
        if (active) setLoaded({ groupId, preference });
      })
      .catch((error: unknown) => {
        console.error("Failed to load group notification preference", error);
        if (active) {
          toast.error("알림 설정을 불러오지 못했습니다.");
          setLoaded(null);
          onOpenChange(false);
        }
      });

    return () => {
      active = false;
    };
  }, [groupId, onOpenChange, open]);

  const current = loaded?.groupId === groupId ? loaded : null;
  const loading = current === null;
  const preference = current?.preference ?? null;

  const save = (level: GroupNotificationLevel | null) => {
    if (!preference) return;
    const previous = preference;

    setLoaded({ groupId, preference: { ...preference, level } });
    setPending(true);
    updateGroupNotificationLevel(groupId, level)
      .catch((error: unknown) => {
        console.error("Failed to save group notification preference", error);
        toast.error(
          "알림 설정을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.",
        );
        setLoaded({ groupId, preference: previous });
      })
      .finally(() => {
        setPending(false);
      });
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>알림 설정</DialogTitle>
          <DialogDescription>
            {groupName}에서 어떤 활동을 알림으로 받을지 정합니다.
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex justify-center py-6">
            <Spinner aria-label="알림 설정 불러오는 중" />
          </div>
        ) : preference ? (
          <>
            <GroupNotificationFields
              label={<p className="text-sm font-medium">알림 수준</p>}
              groupName={groupName}
              level={preference.level}
              defaultLevel={preference.defaultLevel}
              pending={pending}
              onChange={save}
            />
            <p className="text-xs text-muted-foreground">
              앱 알림함과 기기 알림에 함께 적용됩니다. 가입 승인과 역할 변경,
              운영 조치는 이 설정과 관계없이 전달됩니다.
            </p>
          </>
        ) : (
          <p className="py-2 text-sm text-muted-foreground">
            이 그룹의 멤버만 알림 설정을 바꿀 수 있습니다.
          </p>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => changeOpen(false)}
          >
            닫기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

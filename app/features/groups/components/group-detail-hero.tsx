import { BadgeCheckIcon, Globe2Icon, LockIcon } from "lucide-react";

import { GroupAvatar } from "~/features/groups/components/group-avatar";
import { GroupDetailActions } from "~/features/groups/components/group-detail-actions";
import { useGroupMediaUrl } from "~/features/groups/hooks/use-group-media-url";
import type { GroupDetail } from "~/features/groups/model/types";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/shared/ui/tooltip";

export function GroupDetailHero({
  group,
  profileId,
  canAccessSettings,
  onSelectPosts,
  onSelectMembers,
  onSelectSettings,
  onSelectReports,
}: {
  group: GroupDetail;
  profileId: number;
  canAccessSettings: boolean;
  onSelectPosts: () => void;
  onSelectMembers: () => void;
  onSelectSettings: () => void;
  onSelectReports: () => void;
}) {
  const iconUrl = useGroupMediaUrl(group.icon_path);
  const coverUrl = useGroupMediaUrl(group.cover_path);
  const isMember = group.membership_state === "member";
  const isPrivate = group.visibility === "private";
  const VisibilityIcon = isPrivate ? LockIcon : Globe2Icon;

  return (
    // 테두리 없는 모바일에서는 위의 헤더와 한 면이 되도록 페이지 배경을 쓴다. 다크 모드는
    // 카드가 배경보다 밝아서, 카드색이면 헤더·히어로·카테고리 줄이 띠처럼 번갈아 보인다.
    <section className="overflow-hidden border-0 bg-background sm:rounded-xl sm:border sm:bg-card">
      <div className="relative aspect-[4/1] w-full overflow-hidden bg-gradient-to-br from-primary/30 to-primary/5">
        {coverUrl ? (
          <img
            src={coverUrl}
            alt=""
            crossOrigin="anonymous"
            width={1200}
            height={300}
            fetchPriority="high"
            className="size-full object-cover"
          />
        ) : null}
      </div>

      <div className="flex items-start gap-5 p-4 py-2 md:py-4">
        <GroupAvatar
          name={group.name}
          iconUrl={iconUrl}
          className="hidden size-16 shrink-0 rounded-xl text-xl sm:flex sm:size-20"
        />
        <div className="min-w-0 flex-1 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="truncate text-2xl font-bold">
              <button
                type="button"
                className="inline-block max-w-full truncate text-left align-bottom md:hidden"
                onClick={onSelectPosts}
              >
                {group.name}
              </button>
              <span className="hidden truncate md:block">{group.name}</span>
            </h1>
            {group.kind === "official" ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span
                      role="img"
                      aria-label="공식 그룹"
                      className="inline-flex shrink-0 cursor-default"
                    />
                  }
                >
                  <BadgeCheckIcon aria-hidden className="size-6 text-primary" />
                </TooltipTrigger>
                <TooltipContent>공식 그룹입니다</TooltipContent>
              </Tooltip>
            ) : null}
          </div>
          <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
            {group.kind === "official" ? (
              "공식 그룹 · "
            ) : (
              <>
                <VisibilityIcon aria-hidden className="size-3.5 shrink-0" />
                {isPrivate ? "비공개 그룹" : "공개 그룹"} ·{" "}
              </>
            )}
            {isMember ? (
              <button
                type="button"
                className="hover:underline md:cursor-default md:hover:no-underline"
                onClick={onSelectMembers}
              >
                멤버 {group.member_count.toLocaleString("ko-KR")}명
              </button>
            ) : (
              `멤버 ${group.member_count.toLocaleString("ko-KR")}명`
            )}
          </p>
        </div>
        <GroupDetailActions
          group={group}
          profileId={profileId}
          canAccessSettings={canAccessSettings}
          onSelectSettings={onSelectSettings}
          onSelectReports={onSelectReports}
        />
      </div>
    </section>
  );
}

import { ArrowLeftIcon, SearchIcon } from "lucide-react";
import { useNavigate } from "react-router";

import { useGroupMediaUrl } from "~/features/groups/hooks/use-group-media-url";
import { useScrollToTopOnTap } from "~/shared/hooks/use-scroll-to-top-on-tap";
import { useSearchDialogParam } from "~/shared/hooks/use-search-dialog-param";
import { Button } from "~/shared/ui/button";

export function GroupDetailMobileHeader({
  name,
  iconPath,
  canSearch,
}: {
  name: string;
  iconPath: string | null;
  canSearch: boolean;
}) {
  const navigate = useNavigate();
  const iconUrl = useGroupMediaUrl(iconPath);
  // 검색창은 `GroupDetailScreen`이 하나만 그린다. 여기서는 URL만 연다.
  const { openSearch } = useSearchDialogParam();
  const onTap = useScrollToTopOnTap();

  return (
    // 그룹 이름을 누르면 맨 위로 간다. 키보드는 스크롤 영역에서 Home 키로 같은 일을 한다.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <header
      onClick={onTap}
      data-slot="group-detail-mobile-header"
      // 배경은 `PageHeader`처럼 불투명하다(반투명이면 지나가는 이미지 색에 물든다).
      // 높이는 `--app-page-header-h`보다 한 단계 낮다 — 그룹 화면이 계속 붙들고 있어 같으면 목록이 좁아진다.
      className="sticky top-0 z-10 flex h-[calc(3rem+var(--app-safe-t))] items-center gap-2 border-b bg-background px-2 pt-[var(--app-safe-t)] md:hidden"
    >
      {/* 그룹을 빠져나가는 유일한 손잡이라 크게 둔다. */}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="그룹 목록으로 돌아가기"
        onClick={() => void navigate("/groups")}
      >
        <ArrowLeftIcon className="size-5.5" />
      </Button>

      <div className="flex min-w-0 flex-1 items-center gap-2">
        <div className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted text-sm font-semibold">
          {iconUrl ? (
            <img
              src={iconUrl}
              alt=""
              crossOrigin="anonymous"
              width={28}
              height={28}
              className="size-full object-cover"
            />
          ) : (
            name.trim().slice(0, 1)
          )}
        </div>
        <span className="truncate text-base font-semibold">{name}</span>
      </div>

      {canSearch ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="게시물 검색"
          className="focus-visible:border-transparent focus-visible:ring-0"
          onClick={openSearch}
        >
          <SearchIcon aria-hidden="true" />
        </Button>
      ) : null}
    </header>
  );
}

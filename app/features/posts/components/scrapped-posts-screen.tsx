import { useQuery } from "@tanstack/react-query";
import { BookmarkIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { PostPreviewCard } from "~/features/posts/components/post-preview-card";
import { myScrapIdsQuery } from "~/features/posts/data/cache";
import { usePostScrap } from "~/features/posts/hooks/use-post-scrap";
import type { ScrappedPost } from "~/features/posts/model/types";
import { ConfirmDialog } from "~/shared/components/confirm-dialog";
import { useInfiniteScroll } from "~/shared/hooks/use-infinite-scroll";
import { Button } from "~/shared/ui/button";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "~/shared/ui/empty";

/** 바닥에 닿을 때마다 더 그리는 카드 수. 카드마다 요약과 사진을 읽으므로 500개를 한꺼번에 펼치지 않는다. */
const PAGE_SIZE = 20;

/**
 * 내가 스크랩한 게시물을 최근에 담은 순으로 보여 준다. 목록은 loader가 준 것이고, 여기서 스크랩을
 * 풀면 다시 읽지 않고 스크랩 ID 캐시로 걸러 바로 뺀다. 읽을 수 없게 된 게시물도 `볼 수 없는 게시물`
 * 카드로 남긴다 — 상한에 드는 스크랩이라 여기서 지울 수 있어야 한다.
 */
export function ScrappedPostsScreen({
  posts,
}: {
  posts: ScrappedPost[] | null;
}) {
  const { data: scrapIds } = useQuery(myScrapIdsQuery());
  const [shown, setShown] = useState(PAGE_SIZE);
  const remaining = useMemo(() => {
    if (!posts || !scrapIds) return posts ?? [];
    const kept = new Set(scrapIds);
    return posts.filter((post) => kept.has(post.postId));
  }, [posts, scrapIds]);
  const hasMore = remaining.length > shown;
  const sentinelRef = useInfiniteScroll(
    () => setShown((count) => count + PAGE_SIZE),
    { enabled: hasMore },
  );

  if (posts === null) {
    return (
      <p className="px-4 py-6 text-sm text-muted-foreground">
        스크랩을 불러오지 못했습니다.
      </p>
    );
  }

  if (remaining.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <BookmarkIcon />
          </EmptyMedia>
          <EmptyTitle>스크랩한 게시물이 없습니다</EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="flex flex-col gap-4 p-4 md:px-0">
      <ul className="flex flex-col gap-3">
        {remaining.slice(0, shown).map((post) => (
          <ScrappedPostRow key={post.postId} post={post} />
        ))}
      </ul>
      {/* 한 묶음을 그려도 화면이 안 차면 sentinel이 계속 보인 채라, 묶음마다 새로 달아 다시 관찰한다. */}
      {hasMore ? <div key={shown} ref={sentinelRef} aria-hidden /> : null}
    </div>
  );
}

function ScrappedPostRow({ post }: { post: ScrappedPost }) {
  const scrap = usePostScrap(post.postId);
  // 취소한 카드는 목록에서 바로 사라져 되돌릴 자리가 없으므로 먼저 묻는다.
  const [confirming, setConfirming] = useState(false);

  return (
    <li className="flex items-start gap-1">
      <PostPreviewCard
        postId={post.postId}
        path={post.path ?? undefined}
        className="min-w-0 flex-1"
      />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="스크랩 취소"
        disabled={!scrap.ready}
        onClick={() => setConfirming(true)}
      >
        <BookmarkIcon className="fill-current" aria-hidden />
      </Button>
      {confirming ? (
        <ConfirmDialog
          title="스크랩을 취소할까요?"
          description="이 게시물이 스크랩 목록에서 사라집니다."
          // 닫는 버튼이 `취소`라 같은 말을 피한다.
          confirmLabel="확인"
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            scrap.toggle();
          }}
        />
      ) : null}
    </li>
  );
}

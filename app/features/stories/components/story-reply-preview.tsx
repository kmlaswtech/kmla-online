import { useQuery } from "@tanstack/react-query";
import { EyeOffIcon, ImageIcon } from "lucide-react";
import { Link } from "react-router";

import { StoryFace } from "~/features/stories/components/story-canvas";
import { STORY_STALE_TIME, storyKeys } from "~/features/stories/data/cache";
import { listActiveStories } from "~/features/stories/data/queries";
import { cn } from "~/shared/lib/utils";
import { Skeleton } from "~/shared/ui/skeleton";

const STORY_LIFETIME_MS = 24 * 60 * 60_000;

export function StoryReplyPreview({
  storyId,
  path,
  isOwn,
}: {
  storyId: number;
  path: string;
  isOwn: boolean;
}) {
  // 홈 스토리와 같은 권한 검사·캐시를 사용한다. 여러 답장이 있어도 목록 요청을 공유한다.
  const query = useQuery({
    queryKey: storyKeys.active(),
    queryFn: listActiveStories,
    staleTime: STORY_STALE_TIME,
    select: (stories) => stories.find(({ id }) => id === storyId) ?? null,
    // 홈에서 읽은 최신 캐시라도 새 답장의 스토리가 아직 들어 있지 않을 수 있다.
    refetchOnMount: ({ state }) =>
      state.data?.some(({ id }) => id === storyId) ? true : "always",
    refetchOnWindowFocus: true,
    refetchInterval: ({ state }) => {
      if (state.status === "error") return false;
      const story = state.data?.find(({ id }) => id === storyId);
      return story
        ? Math.max(
            1000,
            Date.parse(story.publishedAt) + STORY_LIFETIME_MS - Date.now(),
          )
        : false;
    },
  });
  const story = query.isError ? null : query.data;
  const checking =
    !query.isFetchedAfterMount && (query.isFetching || query.isPaused);
  const unavailable = !story && !query.isPending;

  return (
    <div
      className={cn(
        "mt-1.5 mb-1.5 flex max-w-full flex-col gap-1",
        isOwn ? "items-end" : "items-start",
      )}
    >
      <span className="text-xs leading-4 text-muted-foreground">
        스토리 답장
      </span>
      <Link
        to={path}
        aria-label="스토리 보기"
        className={cn(
          "relative block max-w-full overflow-hidden rounded-xl border border-border bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          unavailable ? "w-fit" : "aspect-[9/16] w-28",
        )}
      >
        {query.isPending ? (
          <Skeleton className="absolute inset-0 rounded-none" />
        ) : story ? (
          <>
            <StoryFace story={story} />
            {story.imagePath && !story.thumbnailUrl ? (
              <span className="absolute inset-0 grid place-items-center text-white/80">
                <ImageIcon aria-hidden className="size-5" />
              </span>
            ) : null}
          </>
        ) : (
          <span className="flex items-center gap-1.5 px-2.5 py-2 text-xs text-muted-foreground">
            {checking ? (
              <ImageIcon aria-hidden className="size-4 shrink-0" />
            ) : (
              <EyeOffIcon aria-hidden className="size-4 shrink-0" />
            )}
            {checking
              ? "스토리 확인 중"
              : query.isError
                ? "스토리를 불러오지 못했습니다"
                : "볼 수 없는 스토리"}
          </span>
        )}
      </Link>
    </div>
  );
}

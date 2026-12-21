import { useQuery } from "@tanstack/react-query";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ImageIcon,
  PlusIcon,
  RotateCwIcon,
  XIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "~/shared/lib/toast";

import { StoryComposer } from "~/features/stories/components/story-composer";
import { preloadStoryReactions } from "~/features/stories/components/story-engagement";
import { useStoryParam } from "~/features/stories/components/use-story-param";
import { StoryViewer } from "~/features/stories/components/story-viewer";
import { STORY_STALE_TIME, storyKeys } from "~/features/stories/data/cache";
import { createStoryMediaUrls } from "~/features/stories/data/files";
import {
  listActiveStories,
  type StoryItem,
} from "~/features/stories/data/queries";
import {
  discardStoryUpload,
  getStoryUploads,
  retryStoryUpload,
  startStoryUpload,
  subscribeStoryUploads,
  type StoryDraft,
  type StoryUpload,
  type StoryUploadOutcome,
} from "~/features/stories/data/uploads";
import {
  groupStoriesByAuthor,
  STORY_BACKGROUNDS,
  type StoryAuthorGroup,
} from "~/features/stories/model/story";
import { ConfirmDialog } from "~/shared/components/confirm-dialog";
import { Link } from "react-router";
import { UserAvatar } from "~/shared/components/user-avatar";
import { getQueryClient } from "~/shared/lib/query-client";
import { cn } from "~/shared/lib/utils";
import { Button } from "~/shared/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "~/shared/ui/dialog";
import { Spinner } from "~/shared/ui/spinner";

// 카드는 키보드 포커스 링을 그리지 않는다. 뷰어를 Esc로 닫으면 포커스가 카드로 돌아오면서
// focus-visible 링이 카드 테두리처럼 남아 보이기 때문이다. 그 대신 포커스 때 살짝 어둡게 한다.
const CARD_CLASS =
  "relative h-48 w-28 shrink-0 overflow-hidden rounded-xl bg-muted text-left outline-none focus-visible:brightness-90";

/** 레일 카드가 그 작성자의 다음 장으로 넘어가는 간격. */
const CARD_CYCLE_MS = 5_000;

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

// 첫 화면에 보이는 카드 수. 휴대폰 폭에서 작성 카드 옆으로 서너 장이 보인다. 이 카드들까지
// lazy로 두면 레이아웃이 끝난 뒤에야 낮은 우선순위로 요청이 나가서 사진이 한 박자 늦게 뜬다.
const EAGER_CARD_COUNT = 4;

/**
 * 카드를 누르는 순간 뷰어가 열 장(카드에 지금 보이는 장)의 원본을 서명하고 받기 시작한다. 뷰어도 같은 서명 캐시를
 * 지나므로(`createStoryMediaUrls`) 열리면서 다시 요청하지 않고, 클릭까지의 틈만큼 먼저 뜬다.
 */
function warmStoryImage(story: StoryItem) {
  if (!story.imagePath) return;

  const path = story.imagePath;

  void createStoryMediaUrls([path]).then(
    (urls) => {
      const url = urls.get(path);

      if (!url) return;

      // 뷰어의 <img>와 같은 CORS 모드로 받아야 같은 캐시 항목을 쓴다.
      const preload = new Image();
      preload.crossOrigin = "anonymous";
      preload.src = url;
    },
    () => undefined,
  );
}

/**
 * 올리기가 끝났음을 알린다. 올리는 동안 다른 화면으로 가 레일이 내려간 뒤에도 불리므로 컴포넌트
 * 밖의 함수다.
 */
function announceStoryUpload(outcome: StoryUploadOutcome) {
  if (outcome === "published") {
    toast.success("스토리를 올렸습니다.");
  } else if (outcome === "unconfirmed") {
    toast.info("스토리 업로드 결과를 확인하지 못했습니다.", {
      description: "내 스토리에서 업로드 여부를 확인해 주세요.",
    });
  } else if (outcome === "limit-reached") {
    toast.error("24시간 동안 스토리는 20개까지 올릴 수 있습니다.");
  } else {
    toast.error("스토리를 올리지 못했습니다.", {
      description: "홈 화면에서 다시 시도할 수 있습니다.",
    });
  }
}

export function StoryRail({
  initialItems,
  viewer,
  canWrite,
  canNarrowAudience = false,
}: {
  initialItems: StoryItem[];
  viewer: { pubId: string; name: string; avatarUrl: string | null };
  canWrite: boolean;
  /** 재학생이면 작성 창에서 공개 범위를 좁힐 수 있다. */
  canNarrowAudience?: boolean;
}) {
  const { param, openComposer, openStory, showStory, close } = useStoryParam();
  // 레일은 쿼리 캐시를 구독한다. 로더가 채운 값을 그대로 읽고, 작성·삭제 뒤의 무효화와 당겨서
  // 새로고침이 다시 받은 값도 같은 경로로 들어온다.
  const { data, isPending } = useQuery({
    queryKey: storyKeys.active(),
    queryFn: listActiveStories,
    staleTime: STORY_STALE_TIME,
    // 홈을 띄워 둔 채 다른 창·앱에 다녀오면 다시 읽는다. 전역 기본은 꺼져 있지만, 스토리는 24시간이면
    // 사라지고 순서가 바뀌어도 읽던 위치를 잃지 않는다. `staleTime` 안의 복귀는 요청하지 않는다.
    // 뷰어·작성 창이 열려 있으면 하지 않는다. 보던 스토리가 빠진 목록이 오면 "찾을 수 없음"으로 닫히고,
    // 새 스토리가 오면 넘기던 순서가 바뀐다.
    refetchOnWindowFocus: param.kind === "none",
  });
  // 방금 지운 스토리. 목록 갱신이 주소에서 `?story=`가 빠지기 전에 도착해도 "찾을 수 없음"으로
  // 오인하지 않게 한다.
  const [deletedIds, setDeletedIds] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  // 올리는 중이거나 실패한 내 스토리. 공유를 누르면 작성 창은 바로 닫히고 여기 카드로 이어진다.
  const allUploads = useSyncExternalStore(
    subscribeStoryUploads,
    getStoryUploads,
    getStoryUploads,
  );
  const uploads = allUploads.filter(
    (upload) => upload.ownerPubId === viewer.pubId,
  );

  const items = data ?? initialItems;
  const groups = groupStoriesByAuthor(items, viewer.pubId);
  const missingStory =
    param.kind === "story" &&
    !isPending &&
    !deletedIds.has(param.id) &&
    !items.some((item) => item.id === param.id);

  // 다른 사람의 스토리가 있으면 뷰어를 열기 전에 반응 그림을 받아 둔다.
  const hasOthersStory = groups.some((group) => group.pubId !== viewer.pubId);

  useEffect(() => {
    if (hasOthersStory) preloadStoryReactions();
  }, [hasOthersStory]);

  // 공유 링크로 들어왔는데 이미 만료됐거나 볼 수 없는 스토리면 알리고 param을 걷는다.
  useEffect(() => {
    if (!missingStory) return;

    toast.error(
      "스토리를 찾을 수 없습니다. 24시간이 지났거나 볼 수 없는 스토리입니다.",
      {
        id: "story-not-found",
      },
    );
    close();
  }, [missingStory, close]);

  async function refresh() {
    // 실패하면 지금 목록을 그대로 둔다. 무효화된 상태라 다음 진입에서 다시 받는다.
    await getQueryClient()
      .invalidateQueries({ queryKey: storyKeys.active() })
      .catch(() => undefined);
  }

  return (
    <>
      {groups.length > 0 || canWrite ? (
        <section className="border-b border-border bg-background pt-1 pb-2 md:border-0">
          <StoryRailScroller>
            {/* 넓은 화면에서는 아래 피드 카드와 좌우 끝을 맞춘다. 피드 카드는 여백 없이 열을 꽉
                채우므로 레일도 여백을 두지 않는다. */}
            <div className="flex w-max gap-1.5 px-2 md:px-0">
              {canWrite ? (
                <button
                  type="button"
                  onClick={openComposer}
                  className={cn(
                    CARD_CLASS,
                    // 테두리는 내용 위에 덮는다. 카드 자체에 inset ring을 주면 위를 채운 프로필
                    // 사진이 그 위로 그려져서 아래 글자 칸에만 테두리가 남는다.
                    "flex flex-col bg-card after:pointer-events-none after:absolute after:inset-0 after:rounded-xl after:ring-1 after:ring-border after:ring-inset",
                  )}
                >
                  {/* Facebook처럼 위쪽은 내 프로필 사진으로 채운다. 사진이 없으면 아바타와 같은
                      실루엣을 쓴다(이니셜을 그리지 않는 이유는 UserAvatar 참고). */}
                  <span className="relative min-h-0 flex-1 overflow-hidden bg-muted">
                    <img
                      src={viewer.avatarUrl ?? "/avatar.svg"}
                      crossOrigin="anonymous"
                      alt=""
                      decoding="async"
                      draggable={false}
                      className={cn(
                        "absolute inset-0 size-full object-cover",
                        !viewer.avatarUrl &&
                          "object-contain p-4 opacity-40 dark:opacity-55 dark:invert",
                      )}
                    />
                  </span>

                  <span className="relative flex h-11 shrink-0 items-end justify-center pb-2 text-xs font-semibold">
                    <span className="absolute top-0 left-1/2 flex size-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-action text-action-foreground ring-4 ring-card">
                      <PlusIcon className="size-4" aria-hidden />
                    </span>
                    스토리 만들기
                  </span>
                </button>
              ) : null}

              {uploads.map((upload) => (
                <StoryUploadCard key={upload.id} upload={upload} />
              ))}

              {groups.map((group, index) => (
                <StoryRailCard
                  key={group.pubId}
                  group={group}
                  isMine={group.pubId === viewer.pubId}
                  eager={index < EAGER_CARD_COUNT}
                  // 뷰어나 작성 창이 레일을 덮고 있으면 돌릴 이유가 없다.
                  paused={param.kind !== "none"}
                  onOpen={openStory}
                />
              ))}
            </div>
          </StoryRailScroller>
        </section>
      ) : null}

      {param.kind === "story" && !missingStory && !isPending ? (
        <StoryViewer
          groups={groups}
          storyId={param.id}
          viewerPubId={viewer.pubId}
          onShow={showStory}
          onClose={close}
          onDeleted={async () => {
            setDeletedIds((previous) => new Set(previous).add(param.id));
            close();
            await refresh();
          }}
        />
      ) : null}

      {canWrite ? (
        <StoryComposerDialog
          open={param.kind === "composer"}
          canNarrowAudience={canNarrowAudience}
          onClose={close}
          onSubmit={(draft) => {
            startStoryUpload(viewer.pubId, draft, announceStoryUpload);
            close();
          }}
        />
      ) : null}
    </>
  );
}

/** 넘김 버튼 한 번에 움직이는 양. 보이던 카드 하나가 남아 어디서 이어지는지 알 수 있다. */
const RAIL_PAGE_RATIO = 0.8;

/**
 * 레일의 가로 스크롤 칸. 데스크톱은 마우스 휠이 세로로만 돌아 카드가 넘치면 뒤쪽을 볼 길이
 * 없으므로 넘친 쪽 끝에 넘김 버튼을 띄운다. 모바일은 손가락으로 밀면 되므로 띄우지 않는다.
 */
function StoryRailScroller({ children }: { children: React.ReactNode }) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });

  function measure() {
    const scroller = scrollerRef.current;
    if (!scroller) return;

    // 소수점 폭 때문에 끝까지 가도 1px 남짓 모자랄 수 있다.
    const start = scroller.scrollLeft > 1;
    const end =
      scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1;

    setEdges((previous) =>
      previous.start === start && previous.end === end
        ? previous
        : { start, end },
    );
  }

  // 창 폭이 바뀌거나 카드가 늘고 줄어도 다시 잰다.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;

    measure();
    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    if (scroller.firstElementChild) {
      observer.observe(scroller.firstElementChild);
    }
    return () => observer.disconnect();
  }, []);

  function page(direction: -1 | 1) {
    const scroller = scrollerRef.current;
    if (!scroller) return;

    const reduced = window.matchMedia?.(REDUCED_MOTION_QUERY).matches ?? false;

    scroller.scrollBy({
      left: direction * scroller.clientWidth * RAIL_PAGE_RATIO,
      behavior: reduced ? "auto" : "smooth",
    });
  }

  return (
    <div className="relative">
      <div
        ref={scrollerRef}
        onScroll={measure}
        className="[scrollbar-width:none] overflow-x-auto [&::-webkit-scrollbar]:hidden"
      >
        {children}
      </div>
      {edges.start ? (
        <StoryRailPageButton side="start" onClick={() => page(-1)} />
      ) : null}
      {edges.end ? (
        <StoryRailPageButton side="end" onClick={() => page(1)} />
      ) : null}
    </div>
  );
}

function StoryRailPageButton({
  side,
  onClick,
}: {
  side: "start" | "end";
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="icon"
      aria-label={side === "start" ? "이전 스토리 보기" : "다음 스토리 보기"}
      onClick={onClick}
      // 세로 가운데는 transform이 아니라 margin으로 맞춘다. Button이 누를 때 거는
      // `active:translate-y-px`가 `-translate-y-1/2`를 덮어써 버튼이 반 칸 아래로 떨어진다.
      className={cn(
        "absolute inset-y-0 z-10 my-auto hidden rounded-full shadow-md md:inline-flex",
        side === "start" ? "left-2" : "right-2",
      )}
    >
      {side === "start" ? <ChevronLeftIcon /> : <ChevronRightIcon />}
    </Button>
  );
}

function StoryComposerDialog({
  open,
  canNarrowAudience,
  onClose,
  onSubmit,
}: {
  open: boolean;
  canNarrowAudience: boolean;
  onClose: () => void;
  onSubmit: (draft: StoryDraft) => void;
}) {
  // 닫기 전에 물어볼 내용이 있는지. 닫기 요청이 온 그 순간의 값을 읽어야 해서 ref다.
  const dirtyRef = useRef(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  // 묻는 창을 띄운 채 뒤로가기로 닫혔다. 다음에 열 때 그 창이 남아 있으면 안 된다.
  if (!open && confirmingDiscard) setConfirmingDiscard(false);
  // 작성 창의 effect가 이 함수가 바뀔 때마다 다시 알리지 않게 고정한다. 그러지 않으면 공유한
  // 뒤에도 "내용 있음"으로 되돌아간다.
  const trackDirty = useCallback((dirty: boolean) => {
    dirtyRef.current = dirty;
  }, []);
  // 휴대폰에서는 닫기 버튼이 캔버스 위에 떠 있어, 글이나 링크를 입력하다 그 입력만 그만두려고
  // 누르기 쉽다. 입력 중에는 걷는다.
  const [typing, setTyping] = useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) return;
        // Esc·닫기 버튼·바깥 클릭이 쓰던 스토리를 말없이 버리지 않게 한 번 묻는다. 브라우저
        // 뒤로가기는 막을 수 없어 그대로 닫힌다.
        if (dirtyRef.current) setConfirmingDiscard(true);
        else onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        // 휴대폰에서는 화면을 꽉 채운 검은 바탕의 세로 flex다. 여백 없이 캔버스가 화면을 차지하고
        // 제목 줄은 닫기 버튼만 캔버스 위에 띄운다.
        className="max-h-[calc(100dvh-2rem)] gap-4 overflow-y-auto max-sm:top-0 max-sm:left-0 max-sm:flex max-sm:h-svh max-sm:max-h-svh max-sm:max-w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:flex-col max-sm:gap-0 max-sm:rounded-none max-sm:border-0 max-sm:bg-black max-sm:p-0 max-sm:text-white max-sm:ring-0 sm:max-w-2xl"
      >
        <DialogHeader className="flex-row items-center justify-between gap-3 max-sm:absolute max-sm:top-[max(0.5rem,env(safe-area-inset-top))] max-sm:left-2 max-sm:z-20">
          <DialogTitle className="max-sm:sr-only">스토리 만들기</DialogTitle>

          <DialogClose
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className={cn(
                  "shrink-0 max-sm:size-10 max-sm:rounded-full max-sm:bg-black/50 max-sm:text-white",
                  typing && "max-sm:hidden",
                )}
                aria-label="닫기"
              />
            }
          >
            <XIcon />
          </DialogClose>
        </DialogHeader>

        {open ? (
          <StoryComposer
            canNarrowAudience={canNarrowAudience}
            onSubmit={(draft) => {
              dirtyRef.current = false;
              onSubmit(draft);
            }}
            onDirtyChange={trackDirty}
            onTypingChange={setTyping}
          />
        ) : null}

        {confirmingDiscard ? (
          <ConfirmDialog
            title="작성 중인 스토리"
            description="작성 중인 사진이나 글이 있습니다. 저장하지 않고 나갈까요?"
            confirmLabel="나가기"
            destructive
            onCancel={() => setConfirmingDiscard(false)}
            onConfirm={() => {
              dirtyRef.current = false;
              setConfirmingDiscard(false);
              onClose();
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * 올리는 중이거나 올리지 못한 내 스토리. 작성 창은 공유를 누르면 바로 닫히므로, 올리기가 어떻게
 * 되고 있는지는 이 카드가 알린다. 실패하면 여기서 다시 올리거나 버린다.
 */
function StoryUploadCard({ upload }: { upload: StoryUpload }) {
  const { draft } = upload;
  const failed = upload.status === "failed";

  return (
    <div
      className={cn(
        CARD_CLASS,
        draft.kind === "text" && STORY_BACKGROUNDS[draft.background],
      )}
    >
      {upload.previewUrl ? (
        <img
          src={upload.previewUrl}
          alt=""
          draggable={false}
          className="absolute inset-0 size-full object-cover"
        />
      ) : (
        <span className="absolute inset-0 flex items-center justify-center p-3 text-center text-xs leading-4 font-bold [overflow-wrap:anywhere] break-keep text-white">
          <span className="line-clamp-4">{draft.content}</span>
        </span>
      )}

      <div
        role="status"
        className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/55 p-2 text-center text-xs font-semibold text-white"
      >
        {failed ? (
          <>
            업로드 실패
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => retryStoryUpload(upload.id)}
            >
              <RotateCwIcon data-icon="inline-start" />
              다시 시도
            </Button>
            <button
              type="button"
              onClick={() => discardStoryUpload(upload.id)}
              className="rounded px-2 py-1 text-white/80 underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-white"
            >
              삭제
            </button>
          </>
        ) : (
          <>
            <Spinner aria-hidden className="size-5" />
            업로드 중
          </>
        )}
      </div>
    </div>
  );
}

/**
 * 작성자 카드. 장이 여럿이면 `CARD_CYCLE_MS`마다 다음 장을 보여 주고, 누르면 지금 보이는 장부터
 * 뷰어를 연다. 마우스를 올렸거나 누르고 있거나 키보드 포커스가 있거나 화면 밖이거나 탭이
 * 숨었으면 멈춘다. 움직임 줄이기
 * 설정이면 돌리지 않는다.
 */
function StoryRailCard({
  group,
  isMine,
  eager,
  paused,
  onOpen,
}: {
  group: StoryAuthorGroup<StoryItem>;
  isMine: boolean;
  eager: boolean;
  paused: boolean;
  onOpen: (storyId: number) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [shownIndex, setShownIndex] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [focused, setFocused] = useState(false);
  const [offscreen, setOffscreen] = useState(false);
  const [hidden, setHidden] = useState(false);
  const count = group.stories.length;
  // 목록이 갱신되어 장이 줄었을 수 있다.
  const story = group.stories[shownIndex % count] ?? group.stories[0];
  const cycling =
    count > 1 &&
    !paused &&
    !hovered &&
    !pressed &&
    !focused &&
    !offscreen &&
    !hidden;

  useEffect(() => {
    if (!cycling) return;
    if (window.matchMedia?.(REDUCED_MOTION_QUERY).matches) return;

    const timer = window.setInterval(
      () => setShownIndex((index) => (index + 1) % count),
      CARD_CYCLE_MS,
    );

    return () => window.clearInterval(timer);
  }, [cycling, count]);

  // 다음 장의 축소본을 지금 받아 둔다. 넘어가는 순간에 받기 시작하면 느린 망에서 카드가 잠깐
  // 빈다. 돌지 않는 동안에는 받지 않는다.
  const upcomingThumbnail =
    count > 1
      ? group.stories[(shownIndex + 1) % count]?.thumbnailUrl
      : undefined;

  useEffect(() => {
    if (!cycling || !upcomingThumbnail) return;
    if (window.matchMedia?.(REDUCED_MOTION_QUERY).matches) return;

    // 카드의 <img>와 같은 CORS 모드로 받아야 같은 캐시 항목을 쓴다.
    const preload = new Image();
    preload.crossOrigin = "anonymous";
    preload.src = upcomingThumbnail;
  }, [cycling, upcomingThumbnail]);

  useEffect(() => {
    const button = buttonRef.current;

    if (!button || count < 2 || typeof IntersectionObserver === "undefined") {
      return;
    }

    const observer = new IntersectionObserver(([entry]) =>
      setOffscreen(entry ? !entry.isIntersecting : false),
    );

    observer.observe(button);
    return () => observer.disconnect();
  }, [count]);

  useEffect(() => {
    if (count < 2) return;

    function onVisibilityChange() {
      setHidden(document.visibilityState === "hidden");
    }

    document.addEventListener("visibilitychange", onVisibilityChange);
    return () =>
      document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [count]);

  if (!story) return null;

  const name = story.name;

  return (
    // 프로필 링크를 버튼 안에 넣을 수 없어 카드 위에 겹쳐 둔다.
    <div className="relative shrink-0">
      <button
        ref={buttonRef}
        type="button"
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") setHovered(true);
        }}
        onPointerLeave={() => {
          setHovered(false);
          setPressed(false);
        }}
        onPointerDown={() => {
          setPressed(true);
          warmStoryImage(story);
        }}
        onPointerUp={() => setPressed(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onPointerCancel={() => setPressed(false)}
        onClick={() => onOpen(story.id)}
        className={cn(
          CARD_CLASS,
          story.background && STORY_BACKGROUNDS[story.background],
        )}
        aria-label={
          isMine
            ? `내 스토리 ${count}개 보기`
            : `${name} 스토리 ${count}개 보기`
        }
      >
        {story.thumbnailUrl ? (
          <img
            key={story.id}
            src={story.thumbnailUrl}
            crossOrigin="anonymous"
            alt=""
            loading={eager ? undefined : "lazy"}
            decoding="async"
            className="absolute inset-0 size-full animate-in object-cover duration-300 fade-in"
            draggable={false}
          />
        ) : story.imagePath ? (
          // 사진 스토리인데 축소본을 서명하지 못했다. 글 스토리 모양으로 그리면 배경도 글도 없는
          // 빈 카드가 된다.
          <span className="absolute inset-0 flex items-center justify-center bg-muted text-muted-foreground">
            <ImageIcon className="size-6" aria-hidden />
          </span>
        ) : (
          <span
            key={story.id}
            className="absolute inset-0 flex animate-in items-center justify-center p-3 text-center text-xs leading-4 font-bold [overflow-wrap:anywhere] break-keep text-white duration-300 fade-in"
          >
            <span className="line-clamp-4">{story.content}</span>
          </span>
        )}

        <span className="absolute inset-0 bg-gradient-to-b from-black/30 via-transparent to-black/60" />

        <span className="absolute inset-x-2 bottom-2 line-clamp-2 text-xs leading-4 font-semibold text-white">
          {isMine ? "내 스토리" : name}
        </span>
      </button>
      <Link
        to={`/profile/${group.pubId}`}
        aria-label={`${name} 프로필`}
        className="absolute top-2 left-2 rounded-full bg-action p-[2px] outline-none focus-visible:ring-2 focus-visible:ring-white"
      >
        <UserAvatar src={story.avatarUrl} name={name} className="size-7" />
      </Link>
    </div>
  );
}

import {
  ChevronLeftIcon,
  ChevronRightIcon,
  LinkIcon,
  MoreHorizontalIcon,
  PauseIcon,
  PlayIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { Link } from "react-router";
import { toast } from "~/shared/lib/toast";

import {
  StoryCaption,
  StoryLinkPill,
  StoryPhotoBackdrop,
} from "~/features/stories/components/story-canvas";
import {
  StoryReactionBar,
  StoryViewersPanel,
  StoryViewersTrigger,
  useStoryViewers,
  useStoryViewersPanel,
} from "~/features/stories/components/story-engagement";
import { StoryReplyComposer } from "~/features/stories/components/story-reply-composer";
import { storyKeys } from "~/features/stories/data/cache";
import { createStoryMediaUrls } from "~/features/stories/data/files";
import {
  deleteMyStory,
  markStoryViewed,
} from "~/features/stories/data/mutations";
import type { StoryItem } from "~/features/stories/data/queries";
import {
  findAuthorJump,
  readStoryGesture,
  STORY_BACKGROUNDS,
  STORY_DURATION_MS,
  STORY_HOLD_THRESHOLD_MS,
  storyAudienceBadge,
  type StoryAuthorGroup,
} from "~/features/stories/model/story";
import { ConfirmDialog } from "~/shared/components/confirm-dialog";
import { RelativeTime } from "~/shared/components/relative-time";
import { UserAvatar } from "~/shared/components/user-avatar";
import { useKeyboardViewport } from "~/shared/hooks/use-keyboard-viewport";
import { isIOS } from "~/shared/lib/install-platform";
import { getQueryClient } from "~/shared/lib/query-client";
import { resistDrag } from "~/shared/lib/drag-resistance";
import { clamp } from "~/shared/lib/image-viewer-geometry";
import { cn } from "~/shared/lib/utils";
import { Button } from "~/shared/ui/button";
import { Dialog, DialogContent, DialogTitle } from "~/shared/ui/dialog";
import { Spinner } from "~/shared/ui/spinner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "~/shared/ui/dropdown-menu";

/**
 * 넘어갈 곳이 없는 쪽으로 쓸 때 카드가 움직여 보이는 최대 거리. 위아래로 쓸어 닫을 때와 끝
 * 작성자에서 옆으로 쓸 때다. 놓으면 닫힌다는 걸 알릴 만큼만 움직인다.
 */
const SWIPE_DRAG_LIMIT_PX = 48;

/** 아래로 끌어 닫을 때 카드가 가장 작아지는 배율과, 그만큼 줄어드는 데 걸리는 거리. */
const CLOSE_DRAG_MIN_SCALE = 0.8;
const CLOSE_DRAG_RANGE_PX = 480;
/** 끝까지 끌어도 배경은 이만큼 남긴다. 다 비우면 놓기 전에 이미 닫힌 것처럼 보인다. */
const CLOSE_DRAG_MIN_BACKDROP = 0.35;

/** 손가락이 이만큼 움직이면 가로·세로 중 한 축으로 고정한다. 중간에 축이 바뀌면 카드가 흔들린다. */
const AXIS_LOCK_PX = 10;

/** 옆 작성자로 밀려 넘어가는 시간. */
const SLIDE_MS = 260;

/**
 * 밀려 간 트랙은 새 장이 그려질 때 제자리로 돌린다. 장이 끝내 바뀌지 않아도 이만큼 뒤에는
 * 돌린다. 그러지 않으면 트랙이 화면 밖에 남아 검은 화면만 보인다.
 */
const TRACK_RESET_FALLBACK_MS = 1_000;

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeToPlatform() {
  return () => undefined;
}

/** 읽은 사람 목록이 다 올라왔을 때 장이 줄어드는 비율. 아래 `viewersOpen` 클래스와 같은 값이다. */
const VIEWERS_OPEN_SCALE = 0.34;

/** 위로 쓸다 놓았을 때 목록이 이만큼 올라와 있었으면 연다. */
const VIEWERS_OPEN_PROGRESS = 0.2;

/**
 * 지금 보는 장은 부모가 쥔다(URL의 `?story=<id>`). 뷰어는 그 id가 어느 작성자의 몇 번째 장인지
 * 찾아 그리고, 넘길 때는 다음 장의 id를 `onShow`로 알린다. 부모가 그 id를 찾지 못하는 경우
 * (만료·삭제·권한 없음)는 부모가 처리하므로 여기서는 그리지 않는다.
 */
export function StoryViewer({
  groups,
  storyId,
  viewerPubId,
  onShow,
  onClose,
  onDeleted,
}: {
  groups: StoryAuthorGroup<StoryItem>[];
  storyId: number;
  viewerPubId: string;
  onShow: (storyId: number) => void;
  onClose: () => void;
  onDeleted: () => void | Promise<void>;
}) {
  // 넘긴 장은 주소가 따라오기 전에 먼저 그린다. 주소가 바뀌면 홈 화면 전체가 다시 그려져 한
  // 박자 늦는데, 그사이 들어온 탭이 이전 장 기준으로 계산되면 빠르게 연달아 눌러도 넘어가지
  // 않는다. 주소가 그 장에 닿으면 다시 주소를 따른다.
  const [requestedId, setRequestedId] = useState<number | null>(null);
  if (requestedId !== null && requestedId === storyId) setRequestedId(null);
  const shownStoryId = requestedId ?? storyId;
  const position = findStoryPosition(groups, shownStoryId);

  function show(id: number) {
    setRequestedId(id);
    onShow(id);
  }
  // 닫는 중이다. 주소가 바뀌어 내려가기까지 한 박자 있는데, 그사이 들어온 키 반복·탭·막대 종료가
  // 또 닫으면 history를 두 번 돌려 홈 밖으로 나간다.
  const closingRef = useRef(false);
  function close() {
    if (closingRef.current) return;
    closingRef.current = true;
    onClose();
  }
  const [held, setHeld] = useState(false);
  // 길게 누르고 있으면 머리와 발치를 걷어 사진만 보이게 한다. 탭마다 깜박이지 않게 누른 지
  // `STORY_HOLD_THRESHOLD_MS`가 지나야 걷는다.
  const [chromeHidden, setChromeHidden] = useState(false);
  const holdTimerRef = useRef<number | null>(null);
  // 일시정지 버튼으로 멈췄다. 누르고 있기는 손을 떼면 풀리지만 이것은 다시 누를 때까지 간다.
  // 누르고 있을 수 없는 사용자(키보드·화면 낭독기)가 자동 진행을 멈추는 길이다.
  const [userPaused, setUserPaused] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // 다른 탭으로 가거나 화면을 끄면 멈춘다. 그러지 않으면 아무도 보지 않는 사이 다음 작성자들의
  // 스토리로 넘어간다.
  // 처음부터 읽어 둔다. 가려진 탭에서 연 장을 첫 커밋에 본 것으로 남기지 않는다.
  const [hidden, setHidden] = useState(
    () =>
      typeof document !== "undefined" && document.visibilityState === "hidden",
  );
  const [loadedId, setLoadedId] = useState<number | null>(null);
  // 원본을 받지 못한 장. 축소본을 그대로 둔 채 알리고 진행한다.
  const [failedId, setFailedId] = useState<number | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // 목록에서 프로필에 다녀와도 열린 채로 돌아오게 history 항목에 기억한다.
  const viewersPanel = useStoryViewersPanel();
  const viewersOpen = viewersPanel.open;
  const setViewersOpen = viewersPanel.setOpen;
  const viewersPanelRef = useRef<HTMLElement>(null);
  // 반응 줄을 누르는 중이다. 연달아 누르는 사이 다음 장으로 넘어가면 반응이 엉뚱한 장에 간다.
  const [reacting, setReacting] = useState(false);
  const [replying, setReplying] = useState(false);
  const [replyFocused, setReplyFocused] = useState(false);
  const ios = useSyncExternalStore(subscribeToPlatform, isIOS, () => false);
  const touch = useSyncExternalStore(
    subscribeToPlatform,
    () => window.matchMedia("(pointer: coarse)").matches,
    () => false,
  );
  const [deleting, setDeleting] = useState(false);
  const [imageUrls, setImageUrls] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  // 진행 막대 요소는 state로 받는다. 뷰어는 portal 안이라 처음 열린 커밋의 effect 시점에는
  // 아직 DOM에 붙지 않았을 수 있다. ref 객체로 읽으면 첫 장에서만 애니메이션이 걸리지 않는다.
  const [progressElement, setProgressElement] =
    useState<HTMLSpanElement | null>(null);
  const animationRef = useRef<Animation | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const pressRef = useRef<{
    startedAt: number;
    x: number;
    y: number;
    axis: "x" | "y" | null;
    /** 이 손가락이 읽은 사람 목록을 끌어 올린 정도. */
    viewersProgress: number;
    /** 다 끌어 올리는 데 드는 거리(목록 높이). */
    viewersRange?: number;
  } | null>(null);
  // 옆 작성자로 밀려 가는 중이다. 그동안의 손가락은 무시한다.
  const slideTimerRef = useRef<number | null>(null);
  // 밀려 간 트랙을 새 장이 그려지는 커밋에서 제자리로 돌린다. 그보다 먼저 돌리면 한 프레임 동안
  // 이전 작성자가 다시 보인다.
  const resetTrackRef = useRef(false);
  const resetFallbackRef = useRef<number | null>(null);
  // 밀려 가는 동안은 진행 막대를 멈춘다. 그 사이 막대가 끝나 다음 장으로 넘어가면 밀려 들어오던
  // 작성자와 다른 장이 뜬다.
  const [sliding, setSliding] = useState(false);

  const group = position ? groups[position.group] : undefined;
  const story = position ? group?.stories[position.story] : undefined;
  const following = position
    ? (group?.stories[position.story + 1] ??
      groups[position.group + 1]?.stories[0])
    : undefined;
  const hasPrevious = position
    ? position.story > 0 || position.group > 0
    : false;
  // 옆으로 쓸 때 양옆에 미리 깔아 두는 이웃 작성자의 첫 장.
  const previousAuthorStory = position
    ? groups[position.group - 1]?.stories[0]
    : undefined;
  const nextAuthorStory = position
    ? groups[position.group + 1]?.stories[0]
    : undefined;
  const isMine = group?.pubId === viewerPubId;
  const keyboardViewport = useKeyboardViewport(!isMine, ios);
  const [closedFrame, setClosedFrame] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const visibleHeight = keyboardViewport.height;
  const layoutWidth = typeof window === "undefined" ? 0 : window.innerWidth;
  const closedHeight =
    closedFrame?.width === layoutWidth ? closedFrame.height : null;
  const touchEditing = touch && replyFocused;
  const keyboardOpen =
    keyboardViewport.keyboardOpen ||
    (touchEditing &&
      closedHeight !== null &&
      visibleHeight !== null &&
      closedHeight - visibleHeight >= 1);
  if (
    !keyboardOpen &&
    visibleHeight !== null &&
    closedHeight !== visibleHeight &&
    (!touchEditing || closedHeight === null || visibleHeight > closedHeight)
  ) {
    setClosedFrame({ width: layoutWidth, height: visibleHeight });
  }
  const frameHeight =
    closedHeight ??
    (visibleHeight ?? 0) +
      keyboardViewport.offsetTop +
      keyboardViewport.bottomInset;
  const viewersQuery = useStoryViewers(isMine ? story?.id : undefined);
  const imageUrl = story?.imagePath
    ? (imageUrls.get(story.imagePath) ?? null)
    : null;
  const imageFailed = story !== undefined && failedId === story.id;
  const waitingForImage =
    Boolean(story?.imagePath) && loadedId !== story?.id && !imageFailed;
  const paused =
    held ||
    userPaused ||
    hidden ||
    menuOpen ||
    confirmingDelete ||
    viewersOpen ||
    reacting ||
    replying ||
    waitingForImage ||
    sliding;

  function next() {
    // 옆 작성자로 밀려 가는 중이다. 여기서 넘기면 끝난 뒤의 이동이 이것을 덮어쓴다.
    if (!position || !group || slideTimerRef.current !== null) return;

    const target =
      group.stories[position.story + 1] ??
      groups[position.group + 1]?.stories[0];

    // 마지막 작성자의 마지막 장에서 더 넘기거나 막대가 끝나면 닫고 홈으로 돌아간다.
    // 인스타그램·페이스북 스토리와 같다.
    if (!target) close();
    // 다음 작성자로 넘어갈 때는 쓸어 넘길 때와 같이 밀어 넣는다. 뚝 바뀌면 같은 사람의 다음
    // 장인지 다른 사람인지 알기 어렵다. 이전 작성자로 돌아갈 때는 그 사람의 마지막 장으로 가는데
    // 옆에 깔린 것은 첫 장이라 밀지 않는다.
    else if (target.pubId !== group.pubId) slideToAuthor("next", target.id);
    else show(target.id);
  }

  function clearHoldTimer() {
    if (holdTimerRef.current === null) return;
    window.clearTimeout(holdTimerRef.current);
    holdTimerRef.current = null;
  }

  function release() {
    pressRef.current = null;
    clearHoldTimer();
    setHeld(false);
    setChromeHidden(false);
  }

  /**
   * 쓰는 동안 트랙이 손가락을 따라간다. 옆으로는 이웃 작성자의 카드가 깔려 있으면 1:1로 따라가
   * 그 카드가 딸려 들어오고, 넘어갈 곳이 없으면 저항을 두어 `SWIPE_DRAG_LIMIT_PX` 근처에서
   * 멈춘다. 아래로 끌면 카드가 손가락을 따라 내려가며 작아지고 뒤의 홈이 비쳐, 놓으면 닫힌다는
   * 것을 알린다. 위로는 저항을 둔다. 프레임마다 React를 다시 그리지 않도록 style을 직접 쓴다.
   */
  function dragTrack(dx: number, dy: number) {
    const track = trackRef.current;
    const viewport = viewportRef.current;
    if (!track || !viewport) return;

    const neighbor = dx < 0 ? nextAuthorStory : previousAuthorStory;
    const x = neighbor ? dx : resistDrag(dx, SWIPE_DRAG_LIMIT_PX);
    const closing = clamp(dy / CLOSE_DRAG_RANGE_PX, 0, 1);
    const y = dy > 0 ? dy : resistDrag(dy, SWIPE_DRAG_LIMIT_PX);
    const scale = 1 - closing * (1 - CLOSE_DRAG_MIN_SCALE);

    const moving = dy === 0 ? track : viewport;
    const stationary = dy === 0 ? viewport : track;
    stationary.style.transform = "";
    moving.style.transition = "none";
    moving.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;

    const backdrop = backdropRef.current;

    if (backdrop) {
      backdrop.style.transition = "none";
      backdrop.style.opacity = String(
        1 - closing * (1 - CLOSE_DRAG_MIN_BACKDROP),
      );
    }
  }

  /**
   * 읽은 사람 목록이 올라온 정도(0~1)에 맞춰 목록과 장을 함께 움직인다. 위로 쓸어 열 때와 목록을
   * 끌어 내릴 때 손가락을 따라가게 한다. `null`이면 손을 뗀 것이라 직접 쓴 style을 지우고, 열림
   * 상태의 클래스가 정한 자리로 CSS 전환이 이어 간다.
   */
  function moveViewers(progress: number | null) {
    const viewport = viewportRef.current;
    const panel = viewersPanelRef.current;
    if (!viewport || !panel) return;

    if (progress === null) {
      for (const element of [viewport, panel]) {
        element.style.transition = "";
        element.style.translate = "";
      }
      viewport.style.scale = "";
      return;
    }

    const shown = clamp(progress, 0, 1);

    viewport.style.transition = "none";
    viewport.style.scale = String(1 - shown * (1 - VIEWERS_OPEN_SCALE));
    // 다 올라왔을 때의 자리는 아래 `viewersOpen` 클래스와 같아야 한다. 노치가 있으면 12px가 아니다.
    viewport.style.translate = `0 calc(${shown} * max(0.75rem, env(safe-area-inset-top)))`;
    panel.style.transition = "none";
    panel.style.translate = `0 ${(1 - shown) * 100}%`;
  }

  /** 목록을 아래로 `dy`만큼 끌었다. */
  function dragViewers(dy: number | null) {
    const height = viewersPanelRef.current?.offsetHeight;
    moveViewers(dy === null || !height ? null : 1 - dy / height);
  }

  // 열림 상태가 바뀐 커밋에서 손가락이 놓고 간 style을 지운다. 그 자리에서 새 상태의 자리까지
  // 전환이 이어진다. 놓는 순간에 지우면 상태가 바뀌기 전의 자리로 잠깐 되돌아간다.
  useLayoutEffect(() => {
    moveViewers(null);
  }, [viewersOpen]);

  /** 손가락이 끊겼거나 카드를 벗어났다. 끌던 것을 모두 제자리로 돌린다. */
  function cancelPress() {
    if (!pressRef.current) return;
    release();
    settleTrack();
    moveViewers(null);
  }

  function restoreBackdrop() {
    const backdrop = backdropRef.current;
    if (!backdrop?.style.opacity) return;

    backdrop.style.transition = "opacity 200ms ease-out";
    backdrop.style.opacity = "";
  }

  /** 넘어가지 않고 떼면 제자리로 돌아간다. 옆 작성자로 밀려 가는 중이면 건드리지 않는다. */
  function settleTrack() {
    if (slideTimerRef.current !== null) return;
    const track = trackRef.current;
    const viewport = viewportRef.current;
    if (track?.style.transform) {
      track.style.transition = "transform 200ms ease-out";
      track.style.transform = "";
    }
    if (viewport?.style.transform) {
      viewport.style.transition = "";
      viewport.style.transform = "";
    }
    restoreBackdrop();
  }

  /**
   * 이웃 작성자의 카드가 화면을 다 채울 때까지 밀고 나서 그 장으로 바꾼다. 바꾸는 순간 보이는
   * 것은 이미 깔려 있던 같은 카드라 이어져 보인다. 측정할 폭이 없거나 움직임 줄이기면 바로
   * 바꾼다.
   */
  function slideToAuthor(direction: "previous" | "next", storyId: number) {
    const track = trackRef.current;
    const width = track?.clientWidth ?? 0;
    const reduced = window.matchMedia?.(REDUCED_MOTION_QUERY).matches ?? false;

    if (!track || !width || reduced) {
      if (track) track.style.transform = "";
      show(storyId);
      return;
    }

    track.style.transition = `transform ${SLIDE_MS}ms cubic-bezier(0.22, 0.61, 0.36, 1)`;
    track.style.transform = `translateX(${direction === "next" ? -width : width}px)`;
    setSliding(true);
    slideTimerRef.current = window.setTimeout(() => {
      slideTimerRef.current = null;
      resetTrackRef.current = true;
      setSliding(false);
      show(storyId);
      resetFallbackRef.current = window.setTimeout(
        resetTrack,
        TRACK_RESET_FALLBACK_MS,
      );
    }, SLIDE_MS);
  }

  function resetTrack() {
    const track = trackRef.current;

    if (resetFallbackRef.current !== null) {
      window.clearTimeout(resetFallbackRef.current);
      resetFallbackRef.current = null;
    }
    if (!resetTrackRef.current || !track) return;

    resetTrackRef.current = false;
    track.style.transition = "none";
    track.style.transform = "";
    restoreBackdrop();
  }

  // 새 장이 그려지는 커밋에서 돌린다.
  useLayoutEffect(resetTrack, [story?.id]);

  useEffect(
    () => () => {
      for (const timer of [
        slideTimerRef.current,
        resetFallbackRef.current,
        holdTimerRef.current,
      ]) {
        if (timer !== null) window.clearTimeout(timer);
      }
    },
    [],
  );

  function previous() {
    if (!position || !group || slideTimerRef.current !== null) return;

    const target =
      group.stories[position.story - 1] ??
      groups[position.group - 1]?.stories.at(-1);

    if (target) {
      show(target.id);
      return;
    }

    // 맨 첫 장에서 이전을 누르면 그 장을 처음부터 다시 보여 준다.
    const animation = animationRef.current;

    if (animation) {
      animation.currentTime = 0;
      if (!paused) animation.play();
    }
  }

  // 애니메이션 콜백과 키 처리기는 장이 바뀔 때만 다시 건다. 그 사이에도 최신 위치로 넘기도록
  // 처리기를 ref로 읽는다.
  const navigationRef = useRef({ next, previous });
  useLayoutEffect(() => {
    navigationRef.current = { next, previous };
  });

  // 다른 사람의 장이 화면에 뜨면 봤다고 남긴다. 사진이 아직 안 떴거나 탭이 가려졌으면 본 게
  // 아니다. 처음 본 때만 의미가 있으니 이 뷰어를 연 동안 같은 장은 한 번만 보낸다. 실패해도 보는
  // 데는 지장이 없어 알리지 않고, 그 장에 다시 오면 또 보낸다.
  const markedRef = useRef(new Set<number>());
  const shownId = story?.id;

  useEffect(() => {
    if (shownId === undefined || isMine || waitingForImage || hidden) return;
    if (markedRef.current.has(shownId)) return;

    markedRef.current.add(shownId);
    markStoryViewed(shownId).catch(() => {
      markedRef.current.delete(shownId);
    });
  }, [shownId, isMine, waitingForImage, hidden]);

  // 원본은 그 장을 열 때 서명한다. 다음 장 것도 함께 서명하고 미리 받아 두어 넘길 때 바로
  // 뜨게 한다. 옆으로 쓸어 건너뛸 작성자의 원본은 미리 받지 않는다. 쓸지 않으면 낭비이고, 쓸어도
  // 원본이 올 때까지 축소본을 깔아 둔다. 서명에 실패하면 축소본을 둔 채 알리고 진행한다 — 기다리면
  // 막대가 영영 멈춘다.
  const currentPath = story?.imagePath ?? null;
  const currentId = story?.id;
  const followingPath = following?.imagePath ?? null;

  useEffect(() => {
    if (!currentPath && !followingPath) return;

    let cancelled = false;

    void createStoryMediaUrls([currentPath, followingPath]).then(
      (urls) => {
        if (cancelled) return;

        setImageUrls((previous) => new Map([...previous, ...urls]));

        const followingUrl = followingPath ? urls.get(followingPath) : null;

        if (followingUrl) {
          // 뷰어의 <img>와 같은 CORS 모드로 받아야 같은 캐시 항목을 쓴다.
          const preload = new Image();
          preload.crossOrigin = "anonymous";
          preload.src = followingUrl;
        }
        if (currentPath && !urls.has(currentPath) && currentId !== undefined) {
          setFailedId(currentId);
        }
      },
      () => {
        if (!cancelled && currentPath && currentId !== undefined) {
          setFailedId(currentId);
        }
      },
    );

    return () => {
      cancelled = true;
      // 다른 장에 다녀오면 다시 받아 본다. 잠깐 끊겼던 망이 돌아왔을 수 있다.
      setFailedId(null);
    };
  }, [currentPath, currentId, followingPath]);

  // 진행 막대는 Web Animations로 돌린다. 멈춤과 재개가 `pause()`·`play()` 한 줄이고, 끝나는
  // 시점이 곧 다음 장으로 넘어가는 시점이라 타이머를 따로 두지 않는다.
  useEffect(() => {
    const element = progressElement;

    if (!element || typeof element.animate !== "function") return;

    const animation = element.animate(
      [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }],
      { duration: STORY_DURATION_MS, easing: "linear", fill: "forwards" },
    );

    animation.pause();
    animation.onfinish = () => navigationRef.current.next();
    animationRef.current = animation;

    return () => {
      animation.onfinish = null;
      animation.cancel();
      animationRef.current = null;
    };
  }, [progressElement, story?.id]);

  useEffect(() => {
    const animation = animationRef.current;

    // 끝난 애니메이션에 play()를 부르면 처음부터 다시 돈다. 끝나는 순간 다음 장으로 넘어가거나
    // 닫히므로 그 사이의 한 커밋만 해당한다.
    if (!animation || animation.playState === "finished") return;
    if (paused) animation.pause();
    else animation.play();
  }, [paused, progressElement, story?.id]);

  // document의 capture 단계다. 포커스는 늘 이 dialog 팝업 안에 있는데, Base UI 팝업이 방향키의
  // 전파를 막아 bubble 단계의 window 리스너에는 닿지 않는다(이미지 뷰어와 같다).
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      )
        return;
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      // 열린 메뉴 안의 방향키는 메뉴 항목을 옮긴다.
      if ((event.target as Element | null)?.closest?.('[role="menu"]')) return;
      if (
        (event.target as Element | null)?.closest?.(
          "input, textarea, [contenteditable]",
        )
      )
        return;

      event.preventDefault();
      if (event.key === "ArrowRight") navigationRef.current.next();
      else navigationRef.current.previous();
    }

    // 메뉴나 확인 창, 읽은 사람 목록이 열려 있으면 화살표는 그쪽 몫이다.
    if (confirmingDelete || menuOpen || viewersOpen) return;

    document.addEventListener("keydown", onKeyDown, { capture: true });
    return () =>
      document.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [confirmingDelete, menuOpen, viewersOpen]);

  useEffect(() => {
    function onVisibilityChange() {
      setHidden(document.visibilityState === "hidden");
    }

    onVisibilityChange();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () =>
      document.removeEventListener("visibilitychange", onVisibilityChange);
  }, []);

  async function copyStoryLink() {
    if (!story) return;

    try {
      await navigator.clipboard.writeText(
        new URL(`/?story=${story.id}`, window.location.origin).toString(),
      );
      toast.success("스토리 링크를 복사했습니다.");
    } catch {
      toast.error("스토리 링크를 복사하지 못했습니다.");
    }
  }

  async function remove() {
    if (!story || deleting) return;

    setDeleting(true);

    try {
      await deleteMyStory(story.id);
    } catch {
      toast.error("스토리를 삭제하지 못했습니다.");
      return;
    } finally {
      setDeleting(false);
      setConfirmingDelete(false);
    }

    // 이미 지워졌다. 이후 갱신이 실패해도 삭제 실패로 알리지 않는다.
    await getQueryClient()
      .invalidateQueries({ queryKey: storyKeys.all, refetchType: "none" })
      .catch(() => undefined);
    await Promise.resolve(onDeleted()).catch(() => undefined);
  }

  // 목록을 열 때 새로 받는다. 보는 동안에도 사람이 늘기 때문이다.
  function openViewers() {
    setViewersOpen(true);
    void viewersQuery.refetch();
  }

  if (!position || !group || !story) return null;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open) return;
        // 읽은 사람 목록이 올라와 있으면 Esc는 목록만 내린다.
        if (viewersOpen) setViewersOpen(false);
        else close();
      }}
    >
      <DialogContent
        showCloseButton={false}
        // `overflow-hidden`이 아니라 `overflow-clip`이다. hidden은 스크롤 컨테이너라서, 화면 밖에 깔린
        // 읽은 사람 패널로 포커스가 가거나 그 안을 스크롤하면 뷰어 전체가 위로 밀려 아래에 검은 띠가 남는다.
        className="inset-0 top-0 left-0 h-dvh max-w-none translate-x-0 translate-y-0 place-items-center gap-0 overflow-clip rounded-none bg-transparent p-0 text-white ring-0 sm:max-w-none data-open:zoom-in-100 data-closed:zoom-out-100"
        style={
          keyboardOpen && visibleHeight !== null
            ? ({
                top: keyboardViewport.offsetTop,
                // 보이는 영역에 맞춰 캔버스를 줄이지 않고 답장만 키보드 위로 올린다.
                height: frameHeight,
                "--story-viewport-height": `${frameHeight}px`,
                "--story-reply-inset": `${Math.max(0, frameHeight - visibleHeight)}px`,
              } as CSSProperties)
            : undefined
        }
      >
        {/* 뷰어의 검은 바탕. 팝업 자체에 칠하지 않고 따로 두어, 아래로 끌어 닫는 동안 이것만 옅게
            해서 뒤의 홈이 비치게 한다. */}
        <div
          ref={backdropRef}
          className="absolute inset-0 -z-10 bg-black"
          aria-hidden
        />
        {/* 데스크톱은 카드 양옆이 비어 있어 그 자리에 넘김 버튼을 둔다. 양 끝에서도 자리는 남겨
            카드가 가운데에서 움직이지 않게 한다. 모바일은 카드가 화면을 채우므로 탭만 쓴다. */}
        <div className="flex size-full items-center justify-center gap-4 sm:size-auto">
          <StoryNavButton
            label="이전 스토리"
            hidden={!hasPrevious}
            onClick={previous}
          >
            <ChevronLeftIcon />
          </StoryNavButton>
          {/* 카드 자리. 옆으로 쓸면 안의 트랙이 움직이고 이웃 작성자의 카드가 이 자리 안으로 밀려
              들어온다. 바깥은 잘라서 데스크톱에서도 이웃 카드가 넘김 버튼 쪽으로 새지 않는다. */}
          <div
            ref={viewportRef}
            className={cn(
              "relative flex size-full min-h-0 origin-top flex-col overflow-hidden transition-[transform,scale,translate,border-radius] duration-[380ms] ease-[cubic-bezier(0.32,0.72,0,1)] select-none motion-reduce:transition-none sm:aspect-[9/16] sm:h-[min(var(--story-viewport-height,100dvh),56rem)] sm:w-auto sm:rounded-xl sm:[--story-card-offset:max(0px,calc((var(--story-viewport-height,100dvh)_-_56rem)/2))]",
              // 읽은 사람 목록이 올라오면 위쪽 남은 자리로 작게 줄어든다.
              viewersOpen &&
                "translate-y-[max(0.75rem,env(safe-area-inset-top))] scale-[0.34] rounded-xl",
            )}
          >
            <div
              className={cn(
                "@container-size flex min-h-0 flex-1 items-center justify-center overflow-hidden",
                !isMine &&
                  "mb-[calc(3rem+max(0.75rem,env(safe-area-inset-bottom)))]",
              )}
            >
              <div
                className={cn(
                  "relative overflow-hidden",
                  isMine
                    ? "size-full"
                    : "aspect-[9/16] w-[min(100cqw,56.25cqh)]",
                )}
              >
                <div
                  ref={trackRef}
                  data-testid="story-track"
                  className="absolute inset-0"
                >
                  {previousAuthorStory ? (
                    <div
                      className="absolute inset-0 -translate-x-full"
                      aria-hidden
                    >
                      <StoryFace story={previousAuthorStory} />
                    </div>
                  ) : null}
                  {nextAuthorStory ? (
                    <div
                      className="absolute inset-0 translate-x-full"
                      aria-hidden
                    >
                      <StoryFace story={nextAuthorStory} />
                    </div>
                  ) : null}
                  <div
                    className={cn(
                      "@container absolute inset-0 overflow-hidden",
                      story.background
                        ? STORY_BACKGROUNDS[story.background]
                        : "bg-black",
                    )}
                  >
                    {/* 원본을 받는 동안은 레일이 이미 받아 둔 축소본을 깐다. 옆으로 밀려 들어온 미리보기도
                축소본이라, 장이 바뀌는 순간 검은 화면으로 깜박이지 않는다. */}
                    {story.thumbnailUrl ? (
                      <StoryPhotoBackdrop
                        key={`backdrop-${story.id}`}
                        src={story.thumbnailUrl}
                      />
                    ) : null}
                    {story.thumbnailUrl && loadedId !== story.id ? (
                      <img
                        key={`thumbnail-${story.id}`}
                        src={story.thumbnailUrl}
                        crossOrigin="anonymous"
                        alt=""
                        className="absolute inset-0 size-full object-contain"
                        draggable={false}
                      />
                    ) : null}

                    {imageUrl && !imageFailed ? (
                      <img
                        key={story.id}
                        src={imageUrl}
                        crossOrigin="anonymous"
                        alt={
                          story.content ||
                          `${group.stories[0]?.name} 스토리 사진`
                        }
                        onLoad={() => setLoadedId(story.id)}
                        onError={() => setFailedId(story.id)}
                        className="absolute inset-0 size-full object-contain"
                        draggable={false}
                      />
                    ) : null}

                    {/* 금방 뜨는 사진에서 깜박이지 않게 잠깐 기다렸다 나타난다. */}
                    {waitingForImage ? (
                      <span className="pointer-events-none absolute inset-0 flex animate-story-wait items-center justify-center">
                        <Spinner aria-hidden className="size-7 text-white/90" />
                      </span>
                    ) : null}
                    {imageFailed ? (
                      <p
                        role="status"
                        className="pointer-events-none absolute inset-x-0 top-1/2 mx-auto w-max max-w-[80%] -translate-y-1/2 rounded-full bg-black/60 px-3 py-1.5 text-center text-xs font-medium text-white"
                      >
                        사진을 불러오지 못했습니다
                      </p>
                    ) : null}

                    {story.content ? (
                      <StoryCaption
                        text={story.content}
                        overlay={story.imagePath !== null}
                        hasLink={story.linkUrl !== null}
                        placement={story.layout?.text}
                      />
                    ) : null}

                    {/* 탭 영역. 왼쪽 3분의 1은 이전, 나머지는 다음이다. 누르고 있으면 멈추고, 옆으로 쓸면
                작성자를 건너뛰고, 위나 아래로 쓸면 닫는다. `touch-none`이 없으면 브라우저가 쓸기를 스크롤로 가져가며
                pointercancel을 보내 떼는 순간을 받지 못한다. */}
                    <div
                      data-testid="story-gesture-area"
                      className="absolute inset-0 touch-none"
                      onPointerDown={(event) => {
                        // 옆 작성자로 밀려 가는 동안의 손가락은 받지 않는다.
                        if (slideTimerRef.current !== null) return;
                        if (
                          replying &&
                          document.activeElement instanceof HTMLTextAreaElement
                        ) {
                          document.activeElement.blur();
                          return;
                        }
                        // 마우스로 끌다 카드 밖으로 나가도 떼는 순간을 받는다. 터치는 원래 이렇게 묶인다.
                        event.currentTarget.setPointerCapture(event.pointerId);
                        pressRef.current = {
                          startedAt: Date.now(),
                          x: event.clientX,
                          y: event.clientY,
                          axis: null,
                          viewersProgress: 0,
                        };
                        setHeld(true);
                        clearHoldTimer();
                        holdTimerRef.current = window.setTimeout(() => {
                          holdTimerRef.current = null;
                          setChromeHidden(true);
                        }, STORY_HOLD_THRESHOLD_MS);
                      }}
                      onPointerMove={(event) => {
                        const press = pressRef.current;
                        if (!press) return;

                        const dx = event.clientX - press.x;
                        const dy = event.clientY - press.y;

                        if (!press.axis) {
                          if (
                            Math.max(Math.abs(dx), Math.abs(dy)) < AXIS_LOCK_PX
                          )
                            return;
                          press.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
                          // 쓸기 시작했다. 멈춰 놓고 보려는 게 아니니 머리와 발치를 걷지 않는다.
                          clearHoldTimer();
                          setChromeHidden(false);
                        }
                        if (press.axis === "x") {
                          dragTrack(dx, 0);
                        } else if (isMine && !viewersOpen && dy < 0) {
                          // 자기 장을 위로 쓸면 읽은 사람 목록이 손가락을 따라 올라온다.
                          dragTrack(0, 0);
                          // 높이는 한 번만 잰다. 움직일 때마다 재면 방금 쓴 style 때문에 매번 레이아웃을
                          // 다시 계산한다.
                          if (press.viewersRange === undefined) {
                            const height =
                              viewersPanelRef.current?.offsetHeight ?? 0;

                            press.viewersRange =
                              height > 0 ? height : window.innerHeight;
                          }
                          press.viewersProgress = -dy / press.viewersRange;
                          moveViewers(press.viewersProgress);
                        } else {
                          if (press.viewersProgress) {
                            press.viewersProgress = 0;
                            moveViewers(0);
                          }
                          dragTrack(0, dy);
                        }
                      }}
                      onPointerUp={(event) => {
                        const press = pressRef.current;

                        release();

                        // 다른 곳(버튼·링크)에서 누르기 시작한 손가락이 여기서 떨어진 것은 탭이 아니다.
                        if (!press) return;

                        const rect =
                          event.currentTarget.getBoundingClientRect();
                        const gesture = readStoryGesture({
                          dx: event.clientX - press.x,
                          dy: event.clientY - press.y,
                          durationMs: Date.now() - press.startedAt,
                          x: event.clientX - rect.left,
                          width: rect.width,
                        });

                        // 목록이 올라와 줄어든 장을 누르거나 쓸면 목록만 내린다.
                        if (viewersOpen) {
                          settleTrack();
                          setViewersOpen(false);
                          return;
                        }
                        // 자기 장은 위로 쓸면 읽은 사람이 올라온다. 인스타그램과 같다. 빠르게 튕겼거나
                        // 충분히 끌어 올렸으면 열고, 아니면 도로 내린다.
                        if (
                          isMine &&
                          event.clientY < press.y &&
                          press.axis === "y"
                        ) {
                          settleTrack();
                          if (
                            gesture.kind === "close" ||
                            press.viewersProgress >= VIEWERS_OPEN_PROGRESS
                          ) {
                            openViewers();
                          } else {
                            moveViewers(null);
                          }
                          return;
                        }
                        moveViewers(null);
                        if (gesture.kind === "close") {
                          close();
                          return;
                        }
                        if (gesture.kind === "author" && position) {
                          const jump = findAuthorJump(
                            groups,
                            position.group,
                            gesture.direction,
                          );

                          if (jump.kind === "close") {
                            close();
                            return;
                          }
                          if (jump.kind === "show") {
                            slideToAuthor(gesture.direction, jump.id);
                            return;
                          }
                        }
                        settleTrack();
                        if (gesture.kind !== "tap") return;
                        if (gesture.side === "previous") previous();
                        else next();
                      }}
                      // 터치는 손을 떼면 pointerup 바로 뒤에 pointerleave가 온다. 이미 떼서 처리한 손가락이면
                      // 무시한다. 그러지 않으면 막 밀어 보낸 트랙을 제자리로 되돌린다.
                      onPointerCancel={cancelPress}
                      onPointerLeave={cancelPress}
                      aria-hidden
                    />

                    {story.linkUrl ? (
                      <StoryLinkPill
                        url={story.linkUrl}
                        interactive
                        placement={story.layout?.link}
                      />
                    ) : null}

                    {isMine && (
                      <div
                        className={cn(
                          "pointer-events-none absolute inset-x-0 bottom-0 z-10 flex items-end bg-gradient-to-t from-black/40 to-transparent px-3 pt-10 pb-[max(0.75rem,env(safe-area-inset-bottom))] transition-opacity duration-200 motion-reduce:transition-none",
                          chromeHidden && "opacity-0",
                        )}
                        inert={chromeHidden}
                      >
                        <StoryViewersTrigger
                          viewers={viewersQuery.data}
                          open={viewersOpen}
                          onOpen={openViewers}
                        />
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
            {/* 머리줄은 캔버스 폭과 따로 잡아 키보드가 올라와도 조작할 수 있게 한다. */}
            <div
              className={cn(
                "@container pointer-events-none absolute inset-x-0 top-0 z-10 bg-gradient-to-b from-black/50 to-transparent px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-8 transition-opacity duration-200 motion-reduce:transition-none",
                chromeHidden && "opacity-0",
              )}
              inert={chromeHidden}
            >
              <div className="flex gap-1">
                {group.stories.map((item, index) => (
                  <span
                    key={item.id}
                    className="h-0.5 flex-1 overflow-hidden rounded-full bg-white/35"
                  >
                    {/* Tailwind 4의 scale-x-* 는 `transform`이 아니라 `scale` 속성을 써서
                      애니메이션의 transform과 곱해진다. 그래서 시작값도 transform으로 둔다. */}
                    <span
                      ref={
                        index === position.story
                          ? setProgressElement
                          : undefined
                      }
                      className="block h-full origin-left bg-white"
                      style={{
                        transform: `scaleX(${index < position.story ? 1 : 0})`,
                      }}
                    />
                  </span>
                ))}
              </div>

              <div className="mt-3 flex items-center gap-2">
                {/* 뷰어를 띄운 `?story=` 기록 항목은 남으므로 뒤로 가면 이 장으로 돌아온다. */}
                {/* 사진과 이름을 한 덩어리로 눌러 프로필로 간다. */}
                <Link
                  to={`/profile/${group.pubId}`}
                  aria-label={`${story.name} 프로필`}
                  className="pointer-events-auto flex min-w-0 items-center gap-2.5 rounded-full focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none"
                >
                  <UserAvatar
                    src={story.avatarUrl}
                    name={story.name}
                    className="shrink-0 @max-[220px]:hidden"
                  />
                  <DialogTitle className="min-w-0 truncate text-[15px] font-semibold text-white">
                    {story.name}
                  </DialogTitle>
                </Link>
                <RelativeTime
                  value={story.publishedAt}
                  className="shrink-0 text-xs text-white/70 @max-[300px]:sr-only"
                />
                {/* 범위를 좁힌 스토리는 누구에게 보이는지 알린다. 인스타그램의 친한 친구 표시와 같다. */}
                {storyAudienceBadge(story.audience) ? (
                  <span className="shrink-0 rounded-full bg-white/20 px-2 py-0.5 text-[11px] font-medium text-white @max-[300px]:sr-only">
                    {storyAudienceBadge(story.audience)}
                  </span>
                ) : null}

                <div className="pointer-events-auto ml-auto flex shrink-0 items-center">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="text-white hover:bg-white/15 hover:text-white"
                    aria-label={userPaused ? "재생" : "일시정지"}
                    onClick={() => setUserPaused((value) => !value)}
                  >
                    {userPaused ? <PlayIcon /> : <PauseIcon />}
                  </Button>
                  <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="text-white hover:bg-white/15 hover:text-white"
                          aria-label="스토리 옵션"
                        />
                      }
                    >
                      <MoreHorizontalIcon />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="end"
                      className="w-auto whitespace-nowrap"
                    >
                      <DropdownMenuItem onClick={() => void copyStoryLink()}>
                        <LinkIcon />
                        스토리 링크 복사
                      </DropdownMenuItem>
                      {isMine ? (
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={() => setConfirmingDelete(true)}
                        >
                          <Trash2Icon />
                          스토리 삭제
                        </DropdownMenuItem>
                      ) : null}
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="text-white hover:bg-white/15 hover:text-white"
                    aria-label="닫기"
                    onClick={close}
                  >
                    <XIcon />
                  </Button>
                </div>
              </div>
            </div>
            {!isMine && (
              <div
                className={cn(
                  "absolute inset-x-0 bottom-[max(0px,calc(var(--story-reply-inset,0px)_-_var(--story-card-offset,0px)))] z-20 flex items-center gap-1 bg-black/90 px-2 pt-1 transition-opacity duration-200 motion-reduce:transition-none",
                  chromeHidden && "opacity-0",
                  keyboardOpen
                    ? "pb-2"
                    : "pb-[max(0.75rem,env(safe-area-inset-bottom))]",
                )}
                inert={chromeHidden}
              >
                <StoryReplyComposer
                  key={story.id}
                  story={story}
                  onActiveChange={setReplying}
                  onFocusChange={setReplyFocused}
                />
                <div className="shrink-0" hidden={replying}>
                  <StoryReactionBar
                    storyId={story.id}
                    onActiveChange={setReacting}
                  />
                </div>
              </div>
            )}
          </div>
          {/* 마지막 장에서도 보인다. 누르면 닫히므로 이름도 그렇게 붙인다. */}
          <StoryNavButton
            label={following ? "다음 스토리" : "스토리 닫기"}
            hidden={false}
            onClick={next}
          >
            <ChevronRightIcon />
          </StoryNavButton>
        </div>

        {isMine ? (
          <StoryViewersPanel
            panelRef={viewersPanelRef}
            onDrag={dragViewers}
            open={viewersOpen}
            viewers={viewersQuery.data}
            failed={viewersQuery.isError}
            scrollTop={viewersPanel.scrollTop}
            onScroll={viewersPanel.onScroll}
            onClose={() => setViewersOpen(false)}
          />
        ) : null}

        {confirmingDelete ? (
          <ConfirmDialog
            title="스토리를 삭제할까요?"
            description="삭제한 스토리는 되돌릴 수 없습니다."
            confirmLabel="삭제"
            destructive
            pending={deleting}
            onCancel={() => setConfirmingDelete(false)}
            onConfirm={() => void remove()}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * 옆으로 쓸 때 양옆에 깔아 두는 이웃 작성자의 첫 장. 보기만 하는 그림이라 레일이 이미 받아 둔
 * 축소본과 글, 링크만 그린다. 넘어가면 같은 모양의 실제 장이 그 자리를 이어받는다.
 */
function StoryFace({ story }: { story: StoryItem }) {
  return (
    <div
      className={cn(
        "@container absolute inset-0 overflow-hidden",
        story.background ? STORY_BACKGROUNDS[story.background] : "bg-black",
      )}
    >
      {story.thumbnailUrl ? (
        <>
          <StoryPhotoBackdrop src={story.thumbnailUrl} />
          <img
            src={story.thumbnailUrl}
            crossOrigin="anonymous"
            alt=""
            className="absolute inset-0 size-full object-contain"
            draggable={false}
          />
        </>
      ) : null}
      {story.content ? (
        <StoryCaption
          text={story.content}
          overlay={story.imagePath !== null}
          hasLink={story.linkUrl !== null}
          placement={story.layout?.text}
        />
      ) : null}
      {story.linkUrl ? (
        <StoryLinkPill
          url={story.linkUrl}
          interactive={false}
          placement={story.layout?.link}
        />
      ) : null}
    </div>
  );
}

function StoryNavButton({
  label,
  hidden,
  onClick,
  children,
}: {
  label: string;
  hidden: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-lg"
      aria-label={label}
      aria-hidden={hidden || undefined}
      tabIndex={hidden ? -1 : undefined}
      onClick={onClick}
      className={cn(
        // 모바일은 탭과 쓸기로 넘기므로 보이지 않게 두되, 화면 낭독기에서는 넘길 수 있게 남긴다.
        "shrink-0 rounded-full bg-white/15 text-white hover:bg-white/30 hover:text-white max-sm:sr-only",
        hidden && "invisible",
      )}
    >
      {children}
    </Button>
  );
}

function findStoryPosition(
  groups: StoryAuthorGroup<StoryItem>[],
  storyId: number,
): { group: number; story: number } | null {
  for (const [groupIndex, group] of groups.entries()) {
    const storyIndex = group.stories.findIndex((item) => item.id === storyId);

    if (storyIndex >= 0) return { group: groupIndex, story: storyIndex };
  }

  return null;
}

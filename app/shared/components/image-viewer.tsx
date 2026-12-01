import { Dialog } from "@base-ui/react/dialog";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  ImageOffIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";
import {
  forwardRef,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type RefObject,
  type SyntheticEvent,
} from "react";

import {
  PAGE_GAP,
  ViewerMotion,
  ZOOM_STEP,
  useViewerGestures,
  type ViewerLayout,
} from "~/shared/components/image-viewer-gestures";
import {
  readVideoSound,
  saveVideoSound,
  VideoPlayerControls,
  type VideoPlaybackState,
} from "~/shared/components/video-player-controls";
import {
  IDENTITY,
  MAX_ZOOM,
  MIN_ZOOM,
  clamp,
  clampZoom,
  fitSize,
  type Point,
  type Size,
} from "~/shared/lib/image-viewer-geometry";
import {
  managedDownloadLabel,
  managedDownloadNote,
  useManagedDownload,
  type ManagedDownloadState,
} from "~/shared/hooks/use-managed-download";
import { usesManagedDownload } from "~/shared/lib/file-download";
import type { MotionKind } from "~/shared/lib/media/motion-policy";
import { videoShortcutFor } from "~/shared/lib/media/video-shortcuts";
import { cn } from "~/shared/lib/utils";
import { Button } from "~/shared/ui/button";
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/shared/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "~/shared/ui/dropdown-menu";
import { Spinner } from "~/shared/ui/spinner";

export interface ViewerImage {
  id: string;
  /** 화면에 그릴 URL. 크게 보는 자리라 언제나 원본이다. */
  src: string;
  /**
   * 원본보다 먼저 띄울 축소본이자 하단 썸네일 목록이 그릴 URL. 없으면 `src`로 떨어진다.
   *
   * 그 목록은 **묶음의 모든 이미지**를 한 번에 그린다. 사진 열 장짜리 게시물을 열면 56px 칸 열 개를
   * 채우려고 원본 열 장을 받게 된다.
   */
  thumbSrc?: string;
  /** 저장 버튼이 쓸 URL. 같은 파일이지만 서버가 첨부로 내려주는 주소다. */
  downloadSrc: string;
  /** alt text이자 스크린리더 제목, 저장 파일 이름. */
  name: string;
  /**
   * 원본의 픽셀 치수. 알면 불러오기 전에 자리를 잡아 둔다. 모르면 먼저 도착한 이미지에서 잰다.
   * 축소본이 원본으로 바뀔 때 크기가 튀지 않게 하는 것이 이 값이다.
   */
  width?: number;
  height?: number;
  /** 동영상이나 GIF면 `src`는 MP4이고 `thumbSrc`는 첫 프레임이다. */
  motion?: MotionKind;
}

/**
 * decode까지 마친 원본. 슬라이드는 현재 장에서 두 칸 멀어지면 언마운트되고 뷰어는 닫힐 때마다
 * 새로 마운트되므로, 되돌아왔을 때 축소본으로 내려가지 않으려면 컴포넌트 밖에서 기억해야 한다.
 */
const shownOriginals = new Set<string>();

const CONTROL_CLASS =
  "pointer-events-auto flex size-10 shrink-0 items-center justify-center rounded-full text-white/85 transition hover:bg-white/15 hover:text-white focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-35";

const NAV_CLASS =
  "absolute top-1/2 hidden size-12 -translate-y-1/2 bg-black/45 backdrop-blur-sm hover:bg-black/65 disabled:invisible sm:flex";

interface NaturalSize extends Size {
  /** 축소본에서 잰 값이다. 비율만 믿을 수 있고 크기는 원본보다 작다. */
  fromThumb: boolean;
}

interface StageBox {
  viewport: Size;
  origin: Point;
  /** 1배 이미지를 놓는 영역. 넓은 화면에서 조작부 자리를 뺀 뷰포트다. */
  stage: { left: number; top: number; width: number; height: number };
}

function measureStage(element: HTMLElement): StageBox {
  const rect = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  const px = (value: string) => Number.parseFloat(value) || 0;
  const left = px(style.paddingLeft);
  const top = px(style.paddingTop);

  return {
    viewport: { width: rect.width, height: rect.height },
    origin: { x: rect.left, y: rect.top },
    stage: {
      left,
      top,
      width: Math.max(0, rect.width - left - px(style.paddingRight)),
      height: Math.max(0, rect.height - top - px(style.paddingBottom)),
    },
  };
}

function sameStageBox(left: StageBox, right: StageBox): boolean {
  return (
    left.viewport.width === right.viewport.width &&
    left.viewport.height === right.viewport.height &&
    left.origin.x === right.origin.x &&
    left.origin.y === right.origin.y &&
    left.stage.left === right.stage.left &&
    left.stage.top === right.stage.top &&
    left.stage.width === right.stage.width &&
    left.stage.height === right.stage.height
  );
}

/** 1배일 때의 이미지 크기. 원본보다 크게 늘리지 않는다 — 작은 사진을 키우면 흐려 보인다. */
function frameSizeFor(
  image: ViewerImage,
  natural: NaturalSize | undefined,
  stage: Size,
): Size {
  if (image.width && image.height) {
    return fitSize(
      { width: image.width, height: image.height },
      stage,
      // 동영상은 플레이어 크기를 채운다. 전체화면에서 작은 영상이 가운데에만 남지 않는다.
      image.motion === "video" ? Infinity : 1,
    );
  }
  if (!natural) return { width: 0, height: 0 };
  return fitSize(natural, stage, natural.fromThumb ? Infinity : 1);
}

function hasDistinctThumbnail(image: ViewerImage): boolean {
  return Boolean(image.thumbSrc && image.thumbSrc !== image.src);
}

/**
 * 뷰어가 전체화면(안드로이드의 하단 탐색 바까지 숨기는 몰입 모드)에 들어갔다면 빠져나온다.
 * 사용자나 시스템이 먼저 빠져나왔다면 아무것도 하지 않는다.
 */
function leaveImmersive(entered: RefObject<boolean>) {
  if (!entered.current) return;
  entered.current = false;
  if (document.fullscreenElement) {
    void document.exitFullscreen().catch(() => undefined);
  }
}

function isSecondClick(lastClick: RefObject<number>): boolean {
  const now = Date.now();
  const second = now - lastClick.current < DOUBLE_CLICK_MS;
  lastClick.current = second ? 0 : now;
  return second;
}

interface WebkitVideoElement extends HTMLVideoElement {
  webkitEnterFullscreen?: () => void;
}

type LockableOrientation = ScreenOrientation & {
  lock?: (orientation: string) => Promise<void>;
};

/** 가로 영상은 휴대폰을 돌리지 않아도 가로로 본다. 지원하지 않는 브라우저에서는 그대로 둔다. */
function lockLandscape() {
  void (screen.orientation as LockableOrientation | undefined)
    ?.lock?.("landscape")
    ?.catch(() => undefined);
}

function unlockOrientation() {
  try {
    screen.orientation?.unlock?.();
  } catch {
    // 잠근 적이 없으면 브라우저에 따라 던진다.
  }
}

/**
 * 모든 사진을 차례로 내려받는다. 숨긴 iframe은 첨부로 내려오는 응답을 받아도 화면을 떠나지
 * 않고, 팝업 차단에도 걸리지 않는다. 한 번에 몰아 요청하면 브라우저가 뒤의 것을 버리므로 간격을
 * 둔다. 여러 파일 다운로드를 허용할지는 브라우저가 따로 묻는다.
 */
function downloadEach(images: ViewerImage[]) {
  images.forEach((image, order) => {
    window.setTimeout(() => {
      const frame = document.createElement("iframe");
      frame.hidden = true;
      frame.src = image.downloadSrc;
      document.body.append(frame);
      window.setTimeout(() => frame.remove(), 60_000);
    }, order * 400);
  });
}

const ControlButton = forwardRef<HTMLButtonElement, ComponentProps<"button">>(
  function ControlButton({ className, ...props }, ref) {
    return (
      <button
        ref={ref}
        type="button"
        className={cn(CONTROL_CLASS, className)}
        {...props}
      />
    );
  },
);

const MENU_ITEM_CLASS = "py-2.5 focus:bg-white/15 focus:text-white";

function DownloadControl({
  image,
  images,
  downloadAll,
}: {
  image: ViewerImage;
  images: ViewerImage[];
  downloadAll: boolean;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const hasMotion = images.some((item) => item.motion);
  const allLabel = hasMotion ? "모든 첨부" : "모든 사진";
  // 실패는 알림으로만 알린다. 이 자리에 '다시 받기'를 남기면 다운로드 메뉴가 가려진다.
  const single = useManagedDownload({ failureMessage: PHOTO_DOWNLOAD_FAILED });
  const all = useManagedDownload({ failureMessage: PHOTO_DOWNLOAD_FAILED });
  // 한 장 받기는 받기 시작한 사진에만 보인다. 받는 사이 다른 사진으로 넘기면 그 사진은 처음 상태다.
  const [singleFor, setSingleFor] = useState<string | null>(null);
  // 모든 사진의 저장 결과는 저장한 사진에서만 보인다. 넘기면 다운로드 메뉴가 돌아온다.
  const [allSavedOn, setAllSavedOn] = useState<string | null>(null);

  // 휴대폰에서는 링크 대신 앱이 받는다(`file-download.ts`). 데스크톱은 링크 기본 동작을 둔다.
  function downloadCurrent(event: { preventDefault(): void }) {
    if (!usesManagedDownload()) return;
    event.preventDefault();
    setSingleFor(image.id);
    void single.start([{ url: image.downloadSrc, fileName: image.name }]);
  }

  const showsAll =
    all.state.status === "saved"
      ? allSavedOn === image.id
      : all.state.status !== "idle";
  if (showsAll) {
    return (
      <ManagedDownloadControl
        state={all.state}
        count={images.length}
        onSave={() => {
          setAllSavedOn(image.id);
          void all.save();
        }}
      />
    );
  }
  if (singleFor === image.id && single.state.status !== "idle") {
    return (
      <ManagedDownloadControl
        state={single.state}
        count={1}
        onSave={() => void single.save()}
      />
    );
  }

  if (!downloadAll || images.length < 2) {
    return (
      <a
        href={image.downloadSrc}
        download={image.name}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="다운로드"
        className={CONTROL_CLASS}
        onClick={downloadCurrent}
      >
        <DownloadIcon className="size-5" />
      </a>
    );
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<ControlButton aria-label="다운로드" />}>
          <DownloadIcon className="size-5" />
        </DropdownMenuTrigger>
        {/* 뷰어가 z-60이라 메뉴는 그보다 위에 떠야 한다. 검은 뷰어 위라 메뉴도 검게 맞춘다. */}
        <DropdownMenuContent
          align="end"
          positionerClassName="z-70"
          className="min-w-48 bg-black text-white ring-white/15"
        >
          <DropdownMenuItem
            className={MENU_ITEM_CLASS}
            onClick={downloadCurrent}
            render={
              // 내용은 Menu.Item이 children으로 채운다.
              <a
                href={image.downloadSrc}
                download={image.name}
                target="_blank"
                rel="noopener noreferrer"
              />
            }
          >
            {image.motion ? "현재 동영상 다운로드" : "현재 사진 다운로드"}
          </DropdownMenuItem>
          <DropdownMenuItem
            className={MENU_ITEM_CLASS}
            onClick={() => setConfirmOpen(true)}
          >
            {allLabel} 다운로드 ({images.length}
            {hasMotion ? "개" : "장"})
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {/* 여러 장을 한꺼번에 받으면 되돌릴 수 없고 브라우저도 따로 묻는다. 그 전에 한 번 확인한다.
          뷰어가 이미 루트 스크롤을 막고 있으므로 Base UI의 스크롤 잠금은 겹쳐 쓰지 않는다. */}
      <Dialog.Root
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        modal="trap-focus"
      >
        <DialogContent
          className="z-70 max-w-xs"
          overlayClassName="z-70"
          showCloseButton={false}
        >
          <DialogHeader>
            <DialogTitle>{allLabel}을 다운로드할까요?</DialogTitle>
            <DialogDescription>
              {hasMotion
                ? `첨부 ${images.length}개를 차례로 내려받습니다.`
                : `사진 ${images.length}장을 차례로 내려받습니다.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setConfirmOpen(false)}
            >
              취소
            </Button>
            <Button
              type="button"
              onClick={() => {
                setConfirmOpen(false);
                if (usesManagedDownload()) {
                  void all.start(
                    images.map((item) => ({
                      url: item.downloadSrc,
                      fileName: item.name,
                    })),
                  );
                } else {
                  downloadEach(images);
                }
              }}
            >
              다운로드
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog.Root>
    </>
  );
}

const PHOTO_DOWNLOAD_FAILED = "사진을 받지 못했어요";

const PILL_CLASS = "w-auto gap-1.5 px-3 text-sm font-medium";

/** 휴대폰에서 받는 중·저장 대기·저장함을 다운로드 버튼 자리에 보인다. */
function ManagedDownloadControl({
  state,
  count,
  onSave,
}: {
  state: ManagedDownloadState;
  count: number;
  onSave: () => void;
}) {
  const label = managedDownloadLabel(state) ?? "다운로드";

  switch (state.status) {
    case "idle":
    case "failed":
      return null;
    case "loading":
      return (
        <ControlButton
          aria-label={label}
          aria-busy
          className={cn(PILL_CLASS, "tabular-nums")}
        >
          <Spinner aria-hidden className="size-4" />
          {state.progress === null
            ? null
            : `${Math.round(state.progress * 100)}%`}
        </ControlButton>
      );
    case "ready":
      return (
        <ControlButton
          aria-label={label}
          onClick={onSave}
          className={cn(
            PILL_CLASS,
            "bg-white text-black hover:bg-white/90 hover:text-black",
          )}
        >
          {count > 1 ? `${count}장 저장` : "저장"}
        </ControlButton>
      );
    case "saved": {
      // 저장 위치는 알림 대신 이 자리에 남긴다. 다시 누르면 받아 둔 사진을 다시 저장한다.
      const note = managedDownloadNote(state);
      return (
        <>
          {note ? (
            <span
              aria-hidden
              className="min-w-0 truncate text-xs text-white/80"
            >
              {note}
            </span>
          ) : null}
          <ControlButton aria-label={label} onClick={onSave}>
            <CheckIcon className="size-5" />
          </ControlButton>
        </>
      );
    }
  }
}

function Filmstrip({
  images,
  activeIndex,
  hidden,
  onSelect,
}: {
  images: ViewerImage[];
  activeIndex: number;
  hidden: boolean;
  onSelect: (index: number) => void;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const activeThumbnailRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const scroller = scrollerRef.current;
    const thumbnail = activeThumbnailRef.current;
    if (!scroller || !thumbnail) return;

    // `scrollIntoView`는 스크롤 조상을 전부 훑어 뷰어 자체까지 밀 수 있다. 이 목록 안에서만 민다.
    const scrollerRect = scroller.getBoundingClientRect();
    const thumbnailRect = thumbnail.getBoundingClientRect();
    if (
      thumbnailRect.left >= scrollerRect.left &&
      thumbnailRect.right <= scrollerRect.right
    ) {
      return;
    }
    scroller.scrollTo({
      left:
        scroller.scrollLeft +
        thumbnailRect.left -
        scrollerRect.left -
        (scrollerRect.width - thumbnailRect.width) / 2,
      behavior: "smooth",
    });
  }, [activeIndex]);

  return (
    <div
      inert={hidden}
      className={cn(
        "absolute inset-x-0 bottom-0 bg-linear-to-t from-black/70 to-transparent transition-opacity duration-200",
        hidden && "opacity-0",
      )}
    >
      <div
        ref={scrollerRef}
        data-testid="image-viewer-filmstrip"
        className="pointer-events-auto scrollbar-none overflow-x-auto overscroll-x-desktop-auto"
      >
        <div className="mx-auto flex w-max gap-2 px-3 pt-6 pb-[calc(0.75rem+var(--app-safe-b))]">
          {images.map((image, index) => {
            const isActive = index === activeIndex;
            return (
              <button
                key={image.id}
                ref={isActive ? activeThumbnailRef : undefined}
                type="button"
                aria-label={`${index + 1}번째 이미지`}
                aria-current={isActive}
                onClick={() => onSelect(index)}
                className={cn(
                  "relative size-14 shrink-0 overflow-hidden rounded-lg ring-2 transition focus-visible:ring-white focus-visible:outline-none",
                  isActive
                    ? "opacity-100 ring-white"
                    : "opacity-55 ring-transparent hover:opacity-90",
                )}
              >
                {image.motion && !image.thumbSrc ? (
                  <span className="block size-full bg-white/15" />
                ) : (
                  <img
                    src={image.thumbSrc ?? image.src}
                    alt=""
                    crossOrigin="anonymous"
                    draggable={false}
                    loading="lazy"
                    className="size-full object-cover"
                  />
                )}
                {image.motion === "video" ? (
                  <span
                    aria-hidden
                    className="absolute inset-0 flex items-center justify-center text-white"
                  >
                    <PlayIcon className="size-4 fill-current drop-shadow" />
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * 한 장. 축소본을 먼저 깔고, 원본은 decode까지 끝난 뒤 그 위로 겹쳐 올린다. 둘은 같은 틀을
 * 가득 채우므로 바뀌는 순간 크기도 자리도 그대로다.
 */
function ImageSlide({
  image,
  isActive,
  left,
  width,
  frame,
  stage,
  zoomed,
  frameRef,
  slideRef,
  onNaturalSize,
}: SlideProps) {
  const hasThumb = hasDistinctThumbnail(image);
  const [originalShown, setOriginalShown] = useState(() =>
    shownOriginals.has(image.src),
  );
  const [thumbLoaded, setThumbLoaded] = useState(false);
  const [originalFailed, setOriginalFailed] = useState(false);
  const [thumbFailed, setThumbFailed] = useState(false);

  const failed = originalFailed && (!hasThumb || thumbFailed);
  const loading = !failed && !originalShown && !thumbLoaded;

  const reportSize = (element: HTMLImageElement, fromThumb: boolean) => {
    if (image.width && image.height) return;
    if (element.naturalWidth === 0 || element.naturalHeight === 0) return;
    onNaturalSize(image.id, {
      width: element.naturalWidth,
      height: element.naturalHeight,
      fromThumb,
    });
  };

  const handleOriginalLoad = (event: SyntheticEvent<HTMLImageElement>) => {
    const element = event.currentTarget;
    reportSize(element, false);
    const reveal = () => {
      shownOriginals.add(image.src);
      setOriginalShown(true);
    };
    // decode 전에 올리면 큰 원본을 그리는 동안 한 프레임이 멈춘다.
    if (typeof element.decode === "function") {
      element.decode().then(reveal, reveal);
    } else {
      reveal();
    }
  };

  const frameLeft = stage.left + (stage.width - frame.width) / 2;
  const frameTop = stage.top + (stage.height - frame.height) / 2;

  return (
    <div
      ref={slideRef}
      data-testid={isActive ? "image-viewer-active-slide" : undefined}
      className="absolute inset-y-0"
      style={{ left, width }}
    >
      {loading || failed ? (
        <div
          className="absolute flex items-center justify-center text-white/70"
          style={{
            left: stage.left,
            top: stage.top,
            width: stage.width,
            height: stage.height,
          }}
        >
          {failed ? (
            <div className="flex flex-col items-center gap-2 text-sm">
              <ImageOffIcon className="size-8" />
              이미지를 불러오지 못했습니다
            </div>
          ) : (
            // 금방 뜨는 사진에서 스피너가 번쩍이지 않게 잠깐 기다렸다 보인다.
            <Spinner className="size-7 animate-in fade-in-0 [--tw-animation-delay:400ms] [--tw-animation-fill-mode:backwards]" />
          )}
        </div>
      ) : null}
      <div
        ref={frameRef}
        data-testid={isActive ? "image-viewer-frame" : undefined}
        className={cn(
          "absolute will-change-transform",
          (frame.width === 0 || failed) && "invisible",
          isActive &&
            (zoomed ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in"),
        )}
        style={{
          left: frameLeft,
          top: frameTop,
          width: frame.width,
          height: frame.height,
        }}
      >
        {hasThumb ? (
          <img
            src={image.thumbSrc}
            alt=""
            crossOrigin="anonymous"
            draggable={false}
            className="absolute inset-0 size-full"
            onLoad={(event) => {
              reportSize(event.currentTarget, true);
              setThumbLoaded(true);
            }}
            onError={() => setThumbFailed(true)}
          />
        ) : null}
        <img
          src={image.src}
          alt={image.name}
          crossOrigin="anonymous"
          draggable={false}
          fetchPriority={isActive ? "high" : "low"}
          data-shown={originalShown || !hasThumb || undefined}
          className={cn(
            "absolute inset-0 size-full transition-opacity duration-150",
            hasThumb && !originalShown && "opacity-0",
          )}
          onLoad={handleOriginalLoad}
          onError={() => setOriginalFailed(true)}
        />
      </div>
    </div>
  );
}

/** 뷰어의 손짓과 키가 현재 장의 재생에 닿는 유일한 길. */
interface ActivePlayer {
  toggle: () => void;
  /** GIF에는 옮길 재생 위치가 없다. */
  seek: ((seconds: number) => void) | null;
  /** 재생 단축키면 처리하고 `true`를 돌려준다. */
  handleKey: (event: KeyboardEvent) => boolean;
  enterSystemFullscreen: () => void;
}

interface SlideProps {
  image: ViewerImage;
  isActive: boolean;
  left: number;
  width: number;
  frame: Size;
  stage: StageBox["stage"];
  zoomed: boolean;
  frameRef: (element: HTMLDivElement | null) => void;
  slideRef: (element: HTMLDivElement | null) => void;
  onNaturalSize: (id: string, size: NaturalSize) => void;
  chromeHidden: boolean;
  hasFilmstrip: boolean;
  /** 재생 중에 조작이 없었다. 조작부를 비켜 준다. */
  onPlaybackIdle: () => void;
  /** 키보드로 재생을 조작했다. 숨긴 조작부를 다시 보인다. */
  onPlaybackActivity: () => void;
  fullscreen: boolean;
  canFullscreen: boolean;
  onToggleFullscreen: () => void;
  /** 현재 장이 동영상·GIF면 그 슬라이드가 채운다. */
  playerRef: RefObject<ActivePlayer | null>;
  viewportHeight: number;
}

/** `Filmstrip`의 높이: 위 여백 1.5rem, 칸 3.5rem, 아래 여백 0.75rem. */
const FILMSTRIP_HEIGHT = "calc(5.75rem + var(--app-safe-b))";
const DOUBLE_CLICK_MS = 300;
const MIN_PLAYBACK_BAR_WIDTH = 360;
const PLAYBACK_CONTROLS_IDLE_MS = 3000;
const PLAYBACK_ACTIVITY_EVENTS = ["pointermove", "pointerdown", "keydown"];

function Slide(props: SlideProps) {
  return props.image.motion ? (
    <MotionSlide {...props} />
  ) : (
    <ImageSlide {...props} />
  );
}

/**
 * 동영상·GIF 한 장. 현재 장일 때만 받아 재생하고 넘기면 멈춘다. 뷰어 표면이 포인터를 잡아 손짓으로
 * 쓰므로 브라우저 기본 조작부는 눌리지 않는다. 그래서 조작부를 직접 그리고 손짓으로 넘기지 않는다.
 * 재생 막대는 GIF에 두지 않는다. 길이를 옮겨 볼 영상이 아니라 반복하는 그림이다.
 */
function MotionSlide({
  image,
  isActive,
  left,
  width,
  frame,
  stage,
  zoomed,
  frameRef,
  slideRef,
  chromeHidden,
  hasFilmstrip,
  onPlaybackIdle,
  onPlaybackActivity,
  fullscreen,
  canFullscreen,
  onToggleFullscreen,
  playerRef,
  viewportHeight,
}: SlideProps) {
  const video = useRef<HTMLVideoElement>(null);
  const [opened, setOpened] = useState(isActive);
  const [failed, setFailed] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [flash, setFlash] = useState<{ key: number; text: string } | null>(
    null,
  );
  const [playback, setPlayback] = useState<VideoPlaybackState>({
    playing: false,
    ended: false,
    currentTime: 0,
    duration: 0,
    buffered: 0,
    volume: 1,
    muted: false,
    rate: 1,
  });
  const { playing, ended } = playback;
  const patchPlayback = (patch: Partial<VideoPlaybackState>) =>
    setPlayback((current) => ({ ...current, ...patch }));
  const isGif = image.motion === "gif";
  // 동영상은 눌러서 연 장만 바로 재생한다. 넘겨서 만난 동영상이 소리를 내며 시작하지 않는다.
  const tappedOpen = useRef(isActive);

  if (isActive && !opened) setOpened(true);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (!isActive) {
      element.pause();
      return;
    }
    if (isGif) return;
    const sound = readVideoSound();
    if (sound) {
      element.volume = sound.volume;
      element.muted = sound.muted;
    }
  }, [isActive, isGif]);

  useEffect(() => {
    const element = video.current;
    if (!element || !isActive) return;
    if (isGif || tappedOpen.current) {
      tappedOpen.current = false;
      void element.play().catch(() => patchPlayback({ playing: false }));
    }
  }, [isActive, isGif, opened]);

  const handlePlaybackIdle = useEffectEvent(onPlaybackIdle);

  // 재생 중에는 조작이 멈추고 조금 지나면 조작부가 영상에서 비켜 준다. 버튼이 전파를 막아도 세도록
  // capture로 듣는다.
  useEffect(() => {
    if (!isActive || !playing || chromeHidden) return;
    let timer = window.setTimeout(
      handlePlaybackIdle,
      PLAYBACK_CONTROLS_IDLE_MS,
    );
    const restart = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(handlePlaybackIdle, PLAYBACK_CONTROLS_IDLE_MS);
    };
    for (const type of PLAYBACK_ACTIVITY_EVENTS) {
      window.addEventListener(type, restart, { capture: true, passive: true });
    }
    return () => {
      window.clearTimeout(timer);
      for (const type of PLAYBACK_ACTIVITY_EVENTS) {
        window.removeEventListener(type, restart, { capture: true });
      }
    };
  }, [isActive, playing, chromeHidden]);

  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 700);
    return () => window.clearTimeout(timer);
  }, [flash]);

  const togglePlayback = () => {
    const element = video.current;
    if (!element) return;
    if (element.paused) {
      void element.play().catch(() => patchPlayback({ playing: false }));
    } else {
      element.pause();
    }
  };

  const showFlash = (text: string) =>
    setFlash((current) => ({ key: (current?.key ?? 0) + 1, text }));

  const seekTo = (time: number) => {
    const element = video.current;
    if (!element) return;
    const next = clamp(time, 0, element.duration || 0);
    element.currentTime = next;
    patchPlayback({ currentTime: next });
  };

  const seekBy = useEffectEvent((seconds: number) => {
    const element = video.current;
    if (!element) return;
    seekTo(element.currentTime + seconds);
    showFlash(`${seconds > 0 ? "+" : "−"}${Math.abs(seconds)}초`);
    onPlaybackActivity();
  });

  const handlePlayerKey = useEffectEvent((event: KeyboardEvent): boolean => {
    const element = video.current;
    if (!element) return false;
    const target = event.target as Element | null;
    const shortcut = videoShortcutFor(event.code);
    // GIF에는 재생과 정지만 있고 화살표는 그대로 장을 넘긴다.
    if (!shortcut || (isGif && shortcut.type !== "toggle")) return false;
    // 버튼의 Space는 그 버튼을 누르고, 소리 막대의 화살표는 막대를 움직인다.
    if (event.code === "Space" && target?.closest?.("button, a")) return false;
    if (
      event.code.startsWith("Arrow") &&
      target?.closest?.("[data-video-volume]")
    ) {
      return false;
    }

    switch (shortcut.type) {
      case "toggle":
        togglePlayback();
        break;
      case "seek":
        seekBy(shortcut.seconds);
        break;
      case "seek-percent":
        seekTo(((element.duration || 0) * shortcut.percent) / 100);
        onPlaybackActivity();
        break;
      case "volume": {
        const next = clamp(element.volume + shortcut.delta, 0, 1);
        element.volume = next;
        element.muted = next === 0;
        showFlash(`소리 ${Math.round(next * 100)}%`);
        onPlaybackActivity();
        break;
      }
      case "mute":
        element.muted = !element.muted;
        showFlash(element.muted ? "소리 끔" : "소리 켬");
        onPlaybackActivity();
        break;
      case "fullscreen":
        onToggleFullscreen();
        break;
    }
    return true;
  });

  const togglePlayer = useEffectEvent(togglePlayback);

  useEffect(() => {
    if (!isActive) return;
    playerRef.current = {
      toggle: togglePlayer,
      seek: isGif ? null : seekBy,
      handleKey: handlePlayerKey,
      enterSystemFullscreen: () => {
        const element: WebkitVideoElement | null = video.current;
        element?.webkitEnterFullscreen?.();
      },
    };
    return () => {
      playerRef.current = null;
    };
  }, [isActive, isGif, playerRef]);

  const barWidth = Math.max(
    frame.width,
    Math.min(stage.width, MIN_PLAYBACK_BAR_WIDTH),
  );

  return (
    <div
      ref={slideRef}
      data-testid={isActive ? "image-viewer-active-slide" : undefined}
      className="absolute inset-y-0"
      style={{ left, width }}
    >
      {failed ? (
        <div
          className="absolute flex flex-col items-center justify-center gap-2 text-sm text-white/70"
          style={stage}
        >
          <ImageOffIcon className="size-8" />
          동영상을 불러오지 못했습니다
        </div>
      ) : null}
      <div
        ref={frameRef}
        data-testid={isActive ? "image-viewer-frame" : undefined}
        className={cn(
          "absolute will-change-transform",
          (frame.width === 0 || failed) && "invisible",
          isActive &&
            (zoomed ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"),
          isActive && chromeHidden && "cursor-none",
        )}
        style={{
          left: stage.left + (stage.width - frame.width) / 2,
          top: stage.top + (stage.height - frame.height) / 2,
          width: frame.width,
          height: frame.height,
        }}
      >
        <video
          ref={video}
          src={opened ? image.src : undefined}
          poster={image.thumbSrc}
          aria-label={image.name}
          crossOrigin="anonymous"
          playsInline
          muted={isGif}
          loop={isGif}
          preload="metadata"
          className="absolute inset-0 size-full"
          onPlay={() => patchPlayback({ playing: true, ended: false })}
          onPause={() => patchPlayback({ playing: false })}
          onEnded={() => patchPlayback({ playing: false, ended: true })}
          onWaiting={() => setWaiting(true)}
          onPlaying={() => setWaiting(false)}
          onCanPlay={() => setWaiting(false)}
          onError={() => setFailed(true)}
          onTimeUpdate={(event) =>
            patchPlayback({
              currentTime: event.currentTarget.currentTime,
              ended: event.currentTarget.ended,
            })
          }
          onDurationChange={(event) =>
            patchPlayback({ duration: event.currentTarget.duration })
          }
          onProgress={(event) => {
            const { buffered } = event.currentTarget;
            if (buffered.length > 0) {
              patchPlayback({ buffered: buffered.end(buffered.length - 1) });
            }
          }}
          onRateChange={(event) =>
            patchPlayback({ rate: event.currentTarget.playbackRate })
          }
          onVolumeChange={(event) => {
            const { volume, muted } = event.currentTarget;
            patchPlayback({ volume, muted });
            if (!isGif && isActive) saveVideoSound(volume, muted);
          }}
        >
          {/* 사용자가 올린 영상이라 자막 파일이 없다. */}
          <track kind="captions" />
        </video>
      </div>
      {isActive && !failed ? (
        <div
          className="pointer-events-none absolute flex items-center justify-center"
          style={stage}
        >
          {/* GIF는 반복하는 그림이라 불러오는 표시를 두지 않고, 재생 버튼은 멈췄을 때만 보인다.
              터치에서는 누르면 조작부가 바뀌므로 자동 재생이 막힌 GIF를 재생할 곳이 이 버튼뿐이다. */}
          {isGif && playing ? null : waiting && !isGif ? (
            <Spinner className="size-10 text-white" />
          ) : flash && !isGif ? (
            <span
              key={flash.key}
              className="rounded-full bg-black/60 px-4 py-2 text-sm font-medium text-white tabular-nums"
            >
              {flash.text}
            </span>
          ) : !chromeHidden ? (
            // 재생 중에는 터치에서만 보인다. 마우스 클릭은 영상이 받는다. 버튼이 받으면 더블클릭의 두 번째가 여기서 끝난다.
            <button
              type="button"
              aria-label={ended ? "다시 재생" : playing ? "일시 정지" : "재생"}
              className={cn(
                "pointer-events-auto size-16 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm transition hover:bg-black/70 focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:outline-none pointer-fine:pointer-events-none",
                playing ? "hidden pointer-coarse:flex" : "flex",
              )}
              onPointerDown={(event) => event.stopPropagation()}
              onPointerUp={(event) => event.stopPropagation()}
              onClick={togglePlayback}
            >
              {ended ? (
                <RotateCcwIcon aria-hidden className="size-7" />
              ) : playing ? (
                <PauseIcon aria-hidden className="size-7 fill-current" />
              ) : (
                <PlayIcon aria-hidden className="size-7 fill-current" />
              )}
            </button>
          ) : null}
        </div>
      ) : null}
      {isActive && !failed && !isGif ? (
        <VideoPlayerControls
          state={playback}
          hidden={chromeHidden}
          fullscreen={fullscreen}
          canFullscreen={canFullscreen}
          // 영상 아래 가장자리에 영상 폭으로 붙인다. 세로 영상은 조작할 폭을 남긴다.
          left={stage.left + (stage.width - barWidth) / 2}
          width={barWidth}
          bottom={`max(${
            hasFilmstrip ? FILMSTRIP_HEIGHT : "var(--app-safe-b)"
          }, ${viewportHeight - stage.top - (stage.height + frame.height) / 2}px)`}
          onTogglePlayback={togglePlayback}
          onToggleFullscreen={onToggleFullscreen}
          onSeek={seekTo}
          onSound={(volume, muted) => {
            const element = video.current;
            if (!element) return;
            element.volume = volume;
            element.muted = muted;
          }}
          onRate={(rate) => {
            if (video.current) video.current.playbackRate = rate;
          }}
        />
      ) : null}
    </div>
  );
}

function ViewerContent({
  images,
  initialImageId,
  open,
  downloadAll,
  backdropRef,
  onClose,
}: {
  images: ViewerImage[];
  initialImageId: string;
  open: boolean;
  downloadAll: boolean;
  backdropRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const chromeRef = useRef<HTMLDivElement>(null);
  const frameElements = useRef(new Map<string, HTMLDivElement>());
  const slideElements = useRef(new Map<string, HTMLDivElement>());
  const motion = useRef(new ViewerMotion());
  const layoutRef = useRef<ViewerLayout | null>(null);
  const animateNextPageRef = useRef(false);
  const chromeVisibleRef = useRef(true);
  const immersiveRef = useRef(false);
  const playerRef = useRef<ActivePlayer | null>(null);
  const lastFrameClickRef = useRef(0);

  const [storedIndex, setStoredIndex] = useState(() =>
    Math.max(
      0,
      images.findIndex((image) => image.id === initialImageId),
    ),
  );
  const [chromeVisible, setChromeVisible] = useState(true);
  const [playerFullscreen, setPlayerFullscreen] = useState(false);
  const [zoomScale, setZoomScale] = useState(MIN_ZOOM);
  const [box, setBox] = useState<StageBox | null>(null);
  const [naturalSizes, setNaturalSizes] = useState<Record<string, NaturalSize>>(
    {},
  );

  // 뷰어가 열려 있는 동안 첨부 목록이 줄어들 수 있다.
  const index = clamp(storedIndex, 0, images.length - 1);
  const activeImage = images[index];
  const activeId = activeImage?.id;
  const pageWidth = box ? box.viewport.width + PAGE_GAP : 0;
  const stageSize: Size = box
    ? { width: box.stage.width, height: box.stage.height }
    : { width: 0, height: 0 };
  const { width: frameWidth, height: frameHeight } = activeImage
    ? frameSizeFor(activeImage, naturalSizes[activeImage.id], stageSize)
    : stageSize;

  const showChrome = (visible: boolean) => {
    chromeVisibleRef.current = visible;
    setChromeVisible(visible);
  };

  /**
   * 터치 기기에서 조작부를 숨길 때 전체화면에도 들어간다. 안드로이드는 그래야 하단 탐색 바가
   * 사라진다. 요청은 사용자 제스처 안에서만 받아 주므로 탭 처리에서 곧바로 부른다. iPhone처럼
   * 요소 전체화면이 없는 곳에서는 조작부만 숨긴다. 한 번 들어가면 뷰어를 닫을 때까지 머문다.
   * Chrome이 들어갈 때마다 해제 안내를 띄우므로, 탭마다 드나들면 그 안내가 계속 뜬다.
   */
  const enterImmersive = () => {
    const root = document.documentElement;
    if (
      immersiveRef.current ||
      document.fullscreenElement ||
      !document.fullscreenEnabled ||
      typeof root.requestFullscreen !== "function"
    ) {
      return;
    }
    immersiveRef.current = true;
    root.requestFullscreen({ navigationUI: "hide" }).catch(() => {
      immersiveRef.current = false;
    });
  };

  const goTo = (next: number) => {
    if (playerFullscreen) return;
    if (next < 0 || next >= images.length || next === index) return;
    // 이웃한 장은 미끄러져 가고, 목록에서 멀리 건너뛸 때는 곧바로 바뀐다.
    animateNextPageRef.current = Math.abs(next - index) === 1;
    setStoredIndex(next);
    setZoomScale(MIN_ZOOM);
  };

  const exitPlayerFullscreen = () => {
    setPlayerFullscreen(false);
    unlockOrientation();
    leaveImmersive(immersiveRef);
  };

  /**
   * 뷰어 전체를 전체화면으로 올린다. 영상 요소만 올리면 재생 막대와 메뉴가 함께 올라가지 못한다.
   * iPhone에는 요소 전체화면이 없어 영상의 시스템 플레이어로 넘긴다.
   */
  const togglePlayerFullscreen = () => {
    if (playerFullscreen) {
      exitPlayerFullscreen();
      return;
    }
    if (!document.fullscreenEnabled) {
      playerRef.current?.enterSystemFullscreen();
      return;
    }
    const root = document.documentElement;
    motion.current.setZoom(IDENTITY);
    setZoomScale(MIN_ZOOM);
    setPlayerFullscreen(true);
    const landscape = (activeImage?.width ?? 0) > (activeImage?.height ?? 0);
    if (document.fullscreenElement) {
      if (landscape) lockLandscape();
      return;
    }
    immersiveRef.current = true;
    root
      .requestFullscreen({ navigationUI: "hide" })
      .then(() => {
        if (landscape) lockLandscape();
      })
      .catch(() => {
        immersiveRef.current = false;
        setPlayerFullscreen(false);
      });
  };

  const gestures = useViewerGestures({
    motion,
    viewport: viewportRef,
    getLayout: () => layoutRef.current,
    canPage: (direction) =>
      !playerFullscreen &&
      index + direction >= 0 &&
      index + direction < images.length,
    onPage: (direction) => goTo(index + direction),
    onFrameClick: () => {
      const player = playerRef.current;
      if (!player) return false;
      player.toggle();
      // 유튜브처럼 더블클릭은 전체화면이다. 재생 상태는 두 번의 클릭이 되돌려 놓는다.
      if (isSecondClick(lastFrameClickRef) && activeImage?.motion === "video") {
        togglePlayerFullscreen();
      }
      return true;
    },
    onDoubleTap: (point) => {
      const seek = playerRef.current?.seek;
      if (!seek || !box) return false;
      seek(point.x < box.viewport.width / 2 ? -10 : 10);
      return true;
    },
    onTap: () => {
      const next = !chromeVisibleRef.current;
      showChrome(next);
      // 동영상의 전체화면은 버튼으로 드나든다. 조작부를 숨길 때마다 들어가면 안내가 영상을 가린다.
      if (!next && activeImage?.motion !== "video") enterImmersive();
    },
    interceptDismiss: () => {
      if (!playerFullscreen) return false;
      exitPlayerFullscreen();
      return true;
    },
    onDismiss: onClose,
    onZoomChange: (zoom) => setZoomScale(zoom.scale),
    // 확대하는 동안에는 전체화면을 바꾸지 않는다. 화면 크기가 바뀌면 손가락 아래의 이미지가 움직인다.
    onZoomGesture: () => showChrome(false),
  });

  useLayoutEffect(() => {
    const element = stageRef.current;
    if (!element) return;

    const update = () =>
      setBox((current) => {
        const next = measureStage(element);
        return current && sameStageBox(current, next) ? current : next;
      });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    motion.current.reducedMotion =
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  }, []);

  // 장이 바뀌면 트랙을 새 자리로 보내고, 확대·끌기 대상을 새 장의 요소로 바꾼다.
  useLayoutEffect(() => {
    const current = motion.current;
    current.track = trackRef.current;
    current.chrome = chromeRef.current;
    current.backdrop = backdropRef.current;
    current.index = index;
    current.pageWidth = pageWidth;

    const frame = activeId
      ? (frameElements.current.get(activeId) ?? null)
      : null;
    if (current.frame !== frame) {
      if (current.frame) current.releaseFrame(current.frame);
      current.frame = frame;
      current.slide = activeId
        ? (slideElements.current.get(activeId) ?? null)
        : null;
      current.zoom = IDENTITY;
      current.dismiss = { x: 0, y: 0 };
    }

    const animate = animateNextPageRef.current;
    animateNextPageRef.current = false;
    current.restTrack(animate);
  }, [activeId, backdropRef, index, pageWidth]);

  // 화면 크기나 이미지 치수가 바뀌면 확대 범위를 다시 잰다. 옛 범위가 남으면 가장자리에 빈 바탕이 드러난다.
  useLayoutEffect(() => {
    if (!box || frameWidth === 0) {
      layoutRef.current = null;
      return;
    }
    const layout: ViewerLayout = {
      viewport: box.viewport,
      origin: box.origin,
      center: {
        x: box.stage.left + box.stage.width / 2,
        y: box.stage.top + box.stage.height / 2,
      },
      frame: { width: frameWidth, height: frameHeight },
    };
    layoutRef.current = layout;

    const current = motion.current;
    if (current.zoom.scale > MIN_ZOOM) {
      current.setZoom(clampZoom(current.zoom, layout));
    }
  }, [box, frameHeight, frameWidth]);

  useEffect(() => {
    if (!open) leaveImmersive(immersiveRef);
  }, [open]);

  useEffect(() => () => leaveImmersive(immersiveRef), []);

  // 뒤로가기 제스처나 시스템이 전체화면을 먼저 끝냈다면 숨겨 둔 조작부도 되돌린다.
  const handleFullscreenChange = useEffectEvent(() => {
    if (document.fullscreenElement || !immersiveRef.current) return;
    immersiveRef.current = false;
    setPlayerFullscreen(false);
    unlockOrientation();
    showChrome(true);
  });

  useEffect(() => {
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () =>
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
  }, []);

  // Popup의 onKeyDown을 쓰지 않는 이유는 이 뷰어가 게시물 상세 dialog 위에 열려 포커스가
  // 여기까지 오지 않을 수 있기 때문이고, capture 단계인 이유는 그 아래 dialog가 방향키를 먼저
  // 삼켜 bubble까지 오지 않기 때문이다.
  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    ) {
      return;
    }
    // 다운로드 메뉴가 열려 있으면 방향키는 메뉴 항목을 옮기고, 확인 창이 떠 있으면 뒤의 사진을 넘기지 않는다.
    if (
      (event.target as Element | null)?.closest?.(
        '[role="menu"], [data-slot="dialog-content"]',
      )
    ) {
      return;
    }
    if (playerRef.current?.handleKey(event)) {
      event.preventDefault();
      return;
    }
    // 재생 막대의 키는 막대가 쓴다. 사진을 넘기지 않는다.
    if ((event.target as Element | null)?.closest?.("input")) return;

    switch (event.key) {
      // 화살표는 동영상에서 재생 위치를 옮기므로(`MotionSlide`) 그 장에서는 Page 키로 넘긴다.
      case "ArrowLeft":
      case "PageUp":
        goTo(index - 1);
        break;
      case "ArrowRight":
      case "PageDown":
        goTo(index + 1);
        break;
      case "+":
      case "=":
        gestures.zoomBy(ZOOM_STEP);
        break;
      case "-":
        gestures.zoomBy(1 / ZOOM_STEP);
        break;
      case "0":
        gestures.resetZoom();
        break;
      default:
        return;
    }
    event.preventDefault();
  });

  useEffect(() => {
    if (!open) return;
    document.addEventListener("keydown", handleKeyDown, { capture: true });
    return () =>
      document.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, [open]);

  if (!activeImage) return null;

  const hasMany = images.length > 1;
  const canFullscreen =
    typeof document !== "undefined" &&
    (document.fullscreenEnabled ||
      "webkitEnterFullscreen" in HTMLVideoElement.prototype);
  // 전체화면에는 영상과 재생 막대만 둔다. 재생 막대는 `chromeVisible`을 그대로 따른다.
  const chromeHidden = !chromeVisible || playerFullscreen;

  return (
    <>
      <Dialog.Title className="sr-only">{activeImage.name}</Dialog.Title>

      <div
        ref={viewportRef}
        data-testid="image-viewer-viewport"
        className="absolute inset-0 touch-none overflow-hidden"
        {...gestures.handlers}
        onPointerMove={(event) => {
          // 터치로 숨긴 조작부는 마우스를 움직이면 돌아온다. 마우스로는 숨길 방법이 없다.
          if (event.pointerType === "mouse" && !chromeVisibleRef.current) {
            showChrome(true);
          }
          gestures.handlers.onPointerMove(event);
        }}
      >
        {/* 1배 이미지를 놓을 자리를 재는 용도. 넓은 화면은 조작부와 겹치지 않게 안쪽으로 들인다. */}
        <div
          ref={stageRef}
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-0",
            !playerFullscreen &&
              (hasMany
                ? "sm:px-20 sm:pt-16 sm:pb-[calc(6rem+var(--app-safe-b))]"
                : "sm:px-20 sm:pt-16 sm:pb-16"),
          )}
        />
        <div
          ref={trackRef}
          data-testid="image-viewer-track"
          className="absolute inset-0 will-change-transform"
        >
          {images.map((image, slideIndex) =>
            // 양옆 한 장씩만 그린다. 넘기는 동안 보일 수 있는 것은 그뿐이다.
            box && Math.abs(slideIndex - index) <= 1 ? (
              <Slide
                key={image.id}
                image={image}
                isActive={slideIndex === index}
                left={slideIndex * pageWidth}
                width={box.viewport.width}
                frame={frameSizeFor(image, naturalSizes[image.id], stageSize)}
                stage={box.stage}
                zoomed={slideIndex === index && zoomScale > MIN_ZOOM}
                frameRef={(element) => {
                  if (element) frameElements.current.set(image.id, element);
                  else frameElements.current.delete(image.id);
                }}
                slideRef={(element) => {
                  if (element) slideElements.current.set(image.id, element);
                  else slideElements.current.delete(image.id);
                }}
                chromeHidden={!chromeVisible}
                hasFilmstrip={hasMany && !playerFullscreen}
                onPlaybackActivity={() => showChrome(true)}
                fullscreen={playerFullscreen}
                canFullscreen={canFullscreen}
                onToggleFullscreen={togglePlayerFullscreen}
                playerRef={playerRef}
                viewportHeight={box.viewport.height}
                onPlaybackIdle={() => {
                  // 다운로드 메뉴를 읽는 동안에는 숨기지 않는다.
                  if (!document.querySelector('[role="menu"]')) {
                    showChrome(false);
                  }
                }}
                onNaturalSize={(id, size) =>
                  setNaturalSizes((current) => {
                    const known = current[id];
                    // 원본에서 잰 값이 있으면 축소본 값으로 덮지 않는다.
                    if (known && (!known.fromThumb || size.fromThumb)) {
                      return current;
                    }
                    return { ...current, [id]: size };
                  })
                }
              />
            ) : null,
          )}
        </div>
      </div>

      {/* 조작부는 이미지 위에 겹친다. 숨기고 보여도 이미지 자리는 그대로라 화면이 흔들리지 않는다. */}
      <div
        ref={chromeRef}
        data-testid="image-viewer-chrome"
        data-hidden={chromeHidden || undefined}
        className="pointer-events-none absolute inset-0"
      >
        <header
          inert={chromeHidden}
          className={cn(
            "absolute inset-x-0 top-0 flex items-center gap-1 bg-linear-to-b from-black/60 to-transparent pt-[max(0.5rem,var(--app-safe-t))] pr-[max(0.5rem,var(--app-safe-r))] pb-6 pl-[max(0.5rem,var(--app-safe-l))] transition-opacity duration-200 sm:bg-none sm:pb-2 md:px-4 md:pt-3",
            chromeHidden && "opacity-0",
          )}
        >
          <p className="min-w-0 flex-1 px-3 text-sm text-white/80 tabular-nums">
            {hasMany ? `${index + 1} / ${images.length}` : null}
          </p>
          <ControlButton
            aria-label="축소"
            disabled={zoomScale <= MIN_ZOOM}
            onClick={() => gestures.zoomBy(1 / ZOOM_STEP)}
            className="max-sm:hidden"
          >
            <ZoomOutIcon className="size-5" />
          </ControlButton>
          <ControlButton
            aria-label="확대"
            disabled={zoomScale >= MAX_ZOOM}
            onClick={() => gestures.zoomBy(ZOOM_STEP)}
            className="max-sm:hidden"
          >
            <ZoomInIcon className="size-5" />
          </ControlButton>
          <DownloadControl
            image={activeImage}
            images={images}
            downloadAll={downloadAll}
          />
          <Dialog.Close render={<ControlButton aria-label="닫기" />}>
            <XIcon className="size-5" />
          </Dialog.Close>
        </header>

        {hasMany ? (
          <div
            inert={chromeHidden}
            className={cn(
              "transition-opacity duration-200",
              chromeHidden && "opacity-0",
            )}
          >
            <ControlButton
              aria-label="이전 이미지"
              disabled={index === 0}
              // 누른 뒤 포커스 링이 버튼에 남지 않게 한다. 키보드 사용자는 방향키가 있다.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => goTo(index - 1)}
              className={cn(NAV_CLASS, "left-4")}
            >
              <ChevronLeftIcon className="size-7" />
            </ControlButton>
            <ControlButton
              aria-label="다음 이미지"
              disabled={index === images.length - 1}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => goTo(index + 1)}
              className={cn(NAV_CLASS, "right-4")}
            >
              <ChevronRightIcon className="size-7" />
            </ControlButton>
          </div>
        ) : null}

        {hasMany ? (
          <Filmstrip
            images={images}
            activeIndex={index}
            hidden={chromeHidden}
            onSelect={goTo}
          />
        ) : null}
      </div>
    </>
  );
}

/**
 * 전체화면 이미지 뷰어.
 *
 * `openImageId`는 "열렸는가, 어느 장에서 열었는가"만 답한다. 일부러 "현재 이미지"를 controlled로
 * 두지 않았다 — 한 장 넘길 때마다 router를 왕복시키면 드래그 도중에 비동기 왕복이 끼어들고,
 * 뒤늦게 도착한 prop이 손가락과 싸운다. 열린 뒤 어느 장을 보고 있는지는 뷰어가 소유한다.
 *
 * 닫히는 애니메이션 동안에는 호출부가 이미 묶음을 내려놓았을 수 있어, 마지막으로 연 묶음을
 * 직접 들고 있다가 애니메이션이 끝나면 버린다.
 */
export function ImageViewer({
  images,
  openImageId,
  downloadAll = false,
  onClose,
}: {
  images: ViewerImage[];
  openImageId: string | null;
  /** 다운로드 버튼에 "모든 사진" 항목을 둔다. 게시물 첨부처럼 한 묶음으로 올린 사진에만 켠다. */
  downloadAll?: boolean;
  onClose: () => void;
}) {
  const popupRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const open =
    openImageId !== null && images.some((image) => image.id === openImageId);
  const [session, setSession] = useState<{
    images: ViewerImage[];
    openImageId: string;
    downloadAll: boolean;
  } | null>(null);

  if (
    openImageId !== null &&
    open &&
    (session?.images !== images ||
      session.openImageId !== openImageId ||
      session.downloadAll !== downloadAll)
  ) {
    setSession({ images, openImageId, downloadAll });
  }

  // 열리자마자 닫히면(화면을 떠나는 렌더 한 번 동안만 `?image=`가 맞아떨어진 경우) Base UI가
  // 닫힘 완료를 알리지 못하고 멈춘다. 애니메이션보다 넉넉히 기다린 뒤에는 직접 내린다.
  useEffect(() => {
    if (open || !session) return;
    const timer = window.setTimeout(() => setSession(null), 500);
    return () => window.clearTimeout(timer);
  }, [open, session]);

  useEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    root.classList.add("image-viewer-open");
    return () => root.classList.remove("image-viewer-open");
  }, [open]);

  if (!session) return null;

  return (
    /* Base UI의 스크롤 잠금은 중첩 dialog에서 폭 보정이 겹치므로 사용하지 않는다. 대신
       뷰어가 열린 동안 루트에 image-viewer-open을 붙여 스크롤과 스크롤바만 직접 막는다. */
    <Dialog.Root
      open={open}
      modal="trap-focus"
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      onOpenChangeComplete={(next) => {
        if (!next) setSession(null);
      }}
    >
      <Dialog.Portal>
        {/* `forceRender` 없이는 Base UI가 중첩 dialog의 백드롭을 건너뛰어, 게시물 상세 안에서 옅은 부모 백드롭만 남는다. 아래 dialog도 `z-50`이라 한 단 올린다. */}
        <Dialog.Backdrop
          ref={backdropRef}
          forceRender
          className="fixed inset-0 z-60 bg-black duration-200 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0"
        />
        <Dialog.Popup
          // 열자마자 닫기/다운로드 버튼에 포커스 링이 박히지 않게 popup 자신으로 보낸다.
          ref={popupRef}
          initialFocus={popupRef}
          className="fixed inset-0 z-60 overflow-hidden duration-200 outline-none select-none data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0"
        >
          <ViewerContent
            key={session.openImageId}
            images={session.images}
            initialImageId={session.openImageId}
            open={open}
            downloadAll={session.downloadAll}
            backdropRef={backdropRef}
            onClose={onClose}
          />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

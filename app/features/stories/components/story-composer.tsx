import {
  CheckIcon,
  CropIcon,
  ImageIcon,
  ImagesIcon,
  LinkIcon,
  TypeIcon,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ComponentType,
  type PointerEvent as ReactPointerEvent,
} from "react";

import {
  STORY_PLACED_LINK_CLASS,
  StoryLinkPillContent,
  StoryPhotoBackdrop,
  storyPlacedCaptionClass,
} from "~/features/stories/components/story-canvas";
import {
  StoryPlacedHandle,
  StoryPlacedHandleHelp,
  useStoryLayoutGestures,
  type StoryLayoutGuides,
} from "~/features/stories/components/story-layout-editor";
import type { StoryDraft } from "~/features/stories/data/uploads";
import {
  buildStoryLayout,
  defaultStoryPlacement,
  isStoryContentValid,
  normalizeStoryContent,
  normalizeStoryLink,
  STORY_AUDIENCES,
  STORY_BACKGROUND_KEYS,
  STORY_BACKGROUNDS,
  STORY_CONTENT_MAX_LENGTH,
  STORY_SCALE_MAX,
  STORY_SCALE_MIN,
  type StoryAudience,
  type StoryBackground,
  type StoryLayout,
  type StoryLayoutElement,
  type StoryPlacement,
} from "~/features/stories/model/story";
import { ImageCropper } from "~/shared/components/image-cropper";
import { useFileDrop } from "~/shared/hooks/use-file-drop";
import {
  compressImage,
  getImageDimensions,
  IMAGE_INPUT_ACCEPT,
} from "~/shared/lib/image/compress";
import { useUnsavedWork } from "~/shared/lib/unsaved-work";
import { cn } from "~/shared/lib/utils";
import { Button } from "~/shared/ui/button";
import { Input } from "~/shared/ui/input";

type Mode = "photo" | "text";

const BACKGROUND_LABELS: Record<StoryBackground, string> = {
  blue: "파랑",
  purple: "보라",
  pink: "분홍",
  orange: "주황",
  green: "초록",
  dark: "검정",
};

/** 사진을 9:16으로 잘라 올릴 때 결과의 긴 변. 원본 정책(`screen`)과 같다. */
const CROP_OUTPUT_EDGE = 2048;
/**
 * "사진 맞추기"에서 사진을 축소해 맞췄을 때 남는 자리의 색. 자른 결과는 9:16 파일이라 이 색이
 * 사진에 그대로 남는다. 맞추지 않은 사진의 여백은 뷰어가 흐린 사진으로 채운다(`StoryPhotoBackdrop`).
 */
const CROP_LETTERBOX_COLOR = "#000";

const ELEMENT_LABELS: Record<StoryLayoutElement, string> = {
  text: "글",
  link: "링크",
};

interface PreparedImage {
  /** 고른 사진을 줄인 것. 다시 자를 때는 늘 여기서 자른다. 자른 결과를 또 자르면 점점 좁아진다. */
  base: File;
  baseUrl: string;
  file: File;
  thumbnail: File;
  width: number;
  height: number;
  previewUrl: string;
}

function defaultPlacements(mode: Mode): Required<StoryLayout> {
  return {
    text: defaultStoryPlacement("text", { overlay: mode === "photo" }),
    link: defaultStoryPlacement("link", { overlay: mode === "photo" }),
  };
}

/**
 * 업로드할 원본과 레일 축소본을 만든다. 축소본은 이미 줄인 원본에서 만든다. 원래 파일(최대
 * 50메가픽셀)을 두 번 디코딩하면 iOS에서 메모리 상한에 먼저 닿는다.
 */
async function prepareStoryImage(source: File) {
  const file = await compressImage(source, "screen");
  const thumbnail = await compressImage(file, "card");
  const [width, height] = await getImageDimensions(file);

  return { file, thumbnail, width, height };
}

export function StoryComposer({
  canNarrowAudience = false,
  onSubmit,
  onDirtyChange,
  onTypingChange,
}: {
  /** 재학생이면 공개 범위를 좁힐 수 있다. 교사의 스토리는 늘 전체 공개다. */
  canNarrowAudience?: boolean;
  /**
   * 공유를 눌렀다. 올리기는 부모가 맡는다(`startStoryUpload`). 작성 창은 올리기가 끝나기를
   * 기다리지 않고 닫힌다.
   */
  onSubmit: (draft: StoryDraft) => void;
  /** 버리면 아까운 내용(사진·글·링크)이 생겼거나 없어졌다. 닫기 전에 물어볼지 정하는 데 쓴다. */
  onDirtyChange?: (dirty: boolean) => void;
  /**
   * 글이나 링크를 입력하기 시작했거나 마쳤다. 입력 중에는 창의 닫기 버튼을 걷는 데 쓴다. 입력만
   * 그만두려다 창 전체를 닫는 일이 없게 한다.
   */
  onTypingChange?: (typing: boolean) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  // 공유는 한 번만 넘긴다. 창이 닫히기까지 한 박자 있는데, 그사이 두 번 눌리면 같은 스토리가
  // 두 번 올라간다.
  const submittedRef = useRef(false);
  const linkInputRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<Mode>("photo");
  const [image, setImage] = useState<PreparedImage | null>(null);
  const [processing, setProcessing] = useState(false);
  const [content, setContent] = useState("");
  const [background, setBackground] = useState<StoryBackground>("blue");
  const [link, setLink] = useState("");
  // 재학생의 기본 범위는 재학생만이다. 교사는 범위를 고르지 않고 늘 전체 공개다.
  const [audience, setAudience] = useState<StoryAudience>(
    canNarrowAudience ? "students" : "everyone",
  );
  const [placements, setPlacements] = useState(() => defaultPlacements(mode));
  const [selected, setSelected] = useState<StoryLayoutElement | null>(null);
  const [cropping, setCropping] = useState(false);
  // 캔버스 위에서 글을 쓰는 중이다. 인스타그램처럼 놓일 자리 위에서 바로 쓴다.
  const [editingText, setEditingText] = useState(false);
  // 휴대폰에서는 링크 칸을 접어 둔다. 캔버스가 화면을 차지해야 한다.
  const [linkOpen, setLinkOpen] = useState(false);
  // 링크 칸을 열 때의 주소. 입력을 취소하면 여기로 되돌린다.
  const linkBeforeEditRef = useRef("");
  // 휴대폰에서는 배경색을 고른 색 하나로 접어 두고, 누르면 아래로 펼친다.
  const [backgroundOpen, setBackgroundOpen] = useState(false);
  const [guides, setGuides] = useState<StoryLayoutGuides>({
    x: false,
    y: false,
  });
  const [error, setError] = useState<string | null>(null);

  // 두 주소의 수명이 다르다. 원본 주소는 사진을 바꿀 때까지, 자른 결과 주소는 다시 자를 때까지
  // 산다. `image` 하나에 묶어 정리하면 자르기를 반영할 때 아직 쓰는 원본 주소까지 해제되어 다시
  // 자르기 창이 빈 사진을 연다.
  const baseUrl = image?.baseUrl;
  const previewUrl = image?.previewUrl;

  useEffect(() => {
    if (!baseUrl) return;
    return () => URL.revokeObjectURL(baseUrl);
  }, [baseUrl]);

  useEffect(() => {
    if (!previewUrl || previewUrl === baseUrl) return;
    return () => URL.revokeObjectURL(previewUrl);
  }, [previewUrl, baseUrl]);

  const normalizedContent = normalizeStoryContent(content);
  const normalizedLink = normalizeStoryLink(link);
  const contentValid = isStoryContentValid(content, {
    required: mode === "text",
  });
  const ready =
    contentValid &&
    normalizedLink !== undefined &&
    (mode === "text" || image !== null) &&
    !processing;
  const dirty = image !== null || content.trim() !== "" || link.trim() !== "";
  const editable = {
    text: Boolean(normalizedContent),
    link: Boolean(normalizedLink),
  };
  // 고른 요소가 사라졌으면(글을 지웠거나 링크가 틀렸으면) 남은 것을 고른 것으로 본다.
  const activeElement =
    selected && editable[selected]
      ? selected
      : editable.text
        ? "text"
        : editable.link
          ? "link"
          : null;

  // 필수 업데이트 창이 다시 불러오기 전에 한 번 미룰 수 있게 알린다.
  useUnsavedWork("story-composer", dirty);

  useEffect(() => {
    onDirtyChange?.(dirty);
    // 뒤로가기로 닫혀 내려갈 때도 알린다. 다음에 연 빈 창을 닫는데 버릴지 물으면 안 된다.
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  const typing = editingText || linkOpen;

  useEffect(() => {
    onTypingChange?.(typing);
    return () => onTypingChange?.(false);
  }, [typing, onTypingChange]);

  function placeElement(
    element: StoryLayoutElement,
    placement: StoryPlacement,
  ) {
    setPlacements((previous) => ({ ...previous, [element]: placement }));
  }

  function cancelLinkEdit() {
    setLink(linkBeforeEditRef.current);
    setLinkOpen(false);
    linkInputRef.current?.blur();
  }

  function editElement(element: StoryLayoutElement) {
    if (element === "text") {
      setEditingText(true);
      return;
    }
    linkBeforeEditRef.current = link;
    setLinkOpen(true);
    // 접혀 있던 칸은 이 커밋에서 보이기 시작하므로 그 뒤에 포커스한다.
    requestAnimationFrame(() => linkInputRef.current?.focus());
  }

  const gestures = useStoryLayoutGestures({
    placements,
    selected: activeElement,
    // 글을 쓰는 동안에는 캔버스가 입력 칸으로 덮여 있다.
    disabled: editingText,
    onSelect: setSelected,
    onChange: placeElement,
    onEdit: editElement,
    // 끄는 동안 매번 불린다. 바뀌지 않았으면 같은 객체를 돌려주어 다시 그리지 않는다.
    onGuidesChange: (next) =>
      setGuides((previous) =>
        previous.x === next.x && previous.y === next.y ? previous : next,
      ),
  });

  function changeMode(next: Mode) {
    if (next === mode) return;
    setMode(next);
    // 글 스토리는 글이 있어야 한다. 비어 있으면 바로 쓰게 한다.
    setEditingText(next === "text" && !normalizedContent);
    // 글의 기본 자리가 종류마다 다르다. 사진 위 글은 아래쪽, 글 스토리는 가운데다. 사용자가 옮기거나
    // 키운 글은 그대로 둔다. 종류를 잠깐 바꿔 봤다고 맞춰 둔 자리를 잃으면 안 된다.
    setPlacements((previous) => {
      const untouched = defaultPlacements(mode).text;
      const moved =
        previous.text.x !== untouched.x ||
        previous.text.y !== untouched.y ||
        previous.text.scale !== untouched.scale;

      return moved
        ? previous
        : { ...previous, text: defaultPlacements(next).text };
    });
  }

  /** 사진을 줄이고 축소본을 만든 뒤 `build`가 돌려준 것으로 올릴 사진을 바꾼다. */
  async function prepareImage(
    source: File,
    build: (
      prepared: Awaited<ReturnType<typeof prepareStoryImage>>,
    ) => PreparedImage,
  ) {
    setProcessing(true);
    setError(null);

    try {
      setImage(build(await prepareStoryImage(source)));
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "이미지를 처리하지 못했습니다.",
      );
    } finally {
      setProcessing(false);
    }
  }

  async function pickImage(file: File | undefined) {
    if (!file) return;

    await prepareImage(file, (prepared) => {
      const url = URL.createObjectURL(prepared.file);

      return {
        ...prepared,
        base: prepared.file,
        baseUrl: url,
        previewUrl: url,
      };
    });
  }

  /** 끌어다 놓았거나 붙여 넣은 것 중 첫 사진을 고른다. 사진이 없으면 아무 일도 하지 않는다. */
  function takeImage(files: FileList | null): boolean {
    const file = [...(files ?? [])].find((item) =>
      item.type.startsWith("image/"),
    );

    if (!file || processing) return false;

    if (mode !== "photo") changeMode("photo");
    setEditingText(false);
    void pickImage(file);
    return true;
  }

  /** 9:16으로 자른 결과로 올릴 사진을 바꾼다. 자르기 전 사진은 다시 자를 때 쓰려고 남긴다. */
  async function applyCrop(cropped: File) {
    if (!image) return;

    setCropping(false);
    // 원본은 그대로 넘긴다. 다시 자를 때도 처음 고른 사진에서 자른다.
    await prepareImage(cropped, (prepared) => ({
      ...prepared,
      base: image.base,
      baseUrl: image.baseUrl,
      previewUrl: URL.createObjectURL(prepared.file),
    }));
  }

  function submit() {
    if (!ready || normalizedLink === undefined || submittedRef.current) return;

    submittedRef.current = true;

    const shared = {
      content: normalizedContent,
      linkUrl: normalizedLink,
      layout: buildStoryLayout(placements, {
        hasText: Boolean(normalizedContent),
        hasLink: Boolean(normalizedLink),
      }),
      audience,
    };

    if (mode === "photo" && image) {
      onSubmit({
        kind: "photo",
        file: image.file,
        thumbnail: image.thumbnail,
        width: image.width,
        height: image.height,
        ...shared,
      });
    } else {
      onSubmit({ kind: "text", background, ...shared });
    }
  }

  const linkInvalid = normalizedLink === undefined;
  const { isDragging, dropHandlers } = useFileDrop(takeImage);

  return (
    <form
      // 링크 칸은 모바일 키보드 때문에 `type="url"`이지만, 스킴 없는 주소도 받으므로 브라우저
      // 검증은 끈다. 판정은 `normalizeStoryLink`가 한다.
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onPaste={(event) => {
        if (takeImage(event.clipboardData.files)) event.preventDefault();
      }}
      {...dropHandlers}
      // 휴대폰에서는 캔버스가 화면 전체다(뷰어도 휴대폰에서는 화면 전체에 그린다). 나머지는 모두
      // 그 위에 뜬다. 두 묶음을 `contents`로 풀어 이 form의 아래쪽에 차례로 쌓고, 종류·도구·크기
      // 막대는 form 기준 absolute로 놓는다. 넓은 화면에서는 캔버스를 왼쪽, 도구를 오른쪽에 둔다.
      className="relative flex min-h-0 min-w-0 flex-1 flex-col justify-end gap-2.5 max-sm:px-3 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex-row sm:items-start sm:justify-start sm:gap-6"
    >
      <div className="max-sm:contents sm:flex sm:w-72 sm:flex-none sm:flex-col sm:gap-3">
        <div className="max-sm:absolute max-sm:inset-0">
          {/* 캔버스가 곧 편집 화면이다. 글과 링크를 끌어 옮기고 두 손가락으로 크기를 바꾼다. */}
          <div
            {...gestures}
            className={cn(
              // 넓은 화면에서 창이 화면보다 길면 캔버스 위에서도 세로로 스크롤할 수 있어야 한다
              // (`touch-pan-y`). 스크롤을 막는 것은 손잡이(`touch-none`)뿐이다. 휴대폰에서는
              // 스크롤할 것이 없고 캔버스가 화면 전체라 터치를 모두 캔버스가 받는다.
              "@container relative overflow-hidden max-sm:size-full max-sm:touch-none sm:aspect-[9/16] sm:w-72 sm:touch-pan-y sm:rounded-xl",
              mode === "text"
                ? STORY_BACKGROUNDS[background]
                : image
                  ? "bg-black"
                  : "bg-muted max-sm:bg-neutral-900",
              isDragging && "ring-2 ring-primary ring-offset-2",
            )}
          >
            {mode === "photo" && image ? (
              <>
                <StoryPhotoBackdrop src={image.previewUrl} />
                <img
                  src={image.previewUrl}
                  alt=""
                  draggable={false}
                  className="absolute inset-0 size-full object-contain"
                />
              </>
            ) : null}

            {mode === "photo" && !image ? (
              <button
                type="button"
                disabled={processing}
                onClick={() => fileInputRef.current?.click()}
                className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:text-white/70"
              >
                <ImageIcon className="size-8" aria-hidden />
                {processing ? "사진 처리 중" : "사진 선택"}
                {processing ? null : (
                  <span className="text-xs max-sm:hidden" aria-hidden>
                    드래그하거나 붙여넣어 추가할 수 있습니다
                  </span>
                )}
              </button>
            ) : null}

            {mode === "text" && !normalizedContent && !editingText ? (
              <button
                type="button"
                onClick={() => setEditingText(true)}
                className="absolute inset-0 flex items-center justify-center text-[6.2cqw] font-bold text-white/70 outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-inset"
              >
                글을 입력하세요
              </button>
            ) : null}

            {normalizedContent && !editingText ? (
              <StoryPlacedHandle
                element="text"
                placement={placements.text}
                selected={activeElement === "text"}
                className={storyPlacedCaptionClass(mode === "photo")}
                onSelect={setSelected}
                onChange={placeElement}
                onEdit={editElement}
              >
                {normalizedContent}
              </StoryPlacedHandle>
            ) : null}

            {normalizedLink ? (
              <StoryPlacedHandle
                element="link"
                placement={placements.link}
                selected={activeElement === "link"}
                disabled={editingText}
                className={STORY_PLACED_LINK_CLASS}
                onSelect={setSelected}
                onChange={placeElement}
                onEdit={editElement}
              >
                <StoryLinkPillContent url={normalizedLink} />
              </StoryPlacedHandle>
            ) : null}

            {/* 끄는 요소가 가운데에 붙었을 때의 안내선. */}
            {guides.x ? (
              <span
                className="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-white/90 shadow-[0_0_2px_rgb(0_0_0/0.6)]"
                aria-hidden
              />
            ) : null}
            {guides.y ? (
              <span
                className="pointer-events-none absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-white/90 shadow-[0_0_2px_rgb(0_0_0/0.6)]"
                aria-hidden
              />
            ) : null}

            {editingText ? (
              <StoryTextEditor
                value={content}
                length={normalizedContent.length}
                onChange={setContent}
                onDone={() => setEditingText(false)}
              />
            ) : null}
          </div>
        </div>

        {/* 휴대폰에서 캔버스 위에 뜬 버튼과 글자가 밝은 사진 위에서도 읽히게 위아래를 어둡게 한다. */}
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-black/45 to-transparent sm:hidden"
          aria-hidden
        />
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-44 bg-gradient-to-t from-black/60 to-transparent sm:hidden"
          aria-hidden
        />

        <StoryPlacedHandleHelp />

        {mode === "text" ? (
          <div
            role="radiogroup"
            aria-label="배경"
            // 휴대폰에서는 도구 아이콘 아래에 세로로 잇는다. 아래쪽에 두면 링크 표시의 기본 자리를 가린다.
            // 평소에는 고른 색 하나만 보이고, 그 색을 누르면 나머지가 차례로 펼쳐진다.
            className={cn(
              "flex shrink-0 justify-center gap-2.5 max-sm:absolute max-sm:top-[calc(max(0.5rem,env(safe-area-inset-top))+6.75rem)] max-sm:right-3.5 max-sm:z-10 max-sm:flex-col",
              editingText && "max-sm:hidden",
            )}
          >
            {STORY_BACKGROUND_KEYS.filter((key) => key !== background).map(
              (key, index) => (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={false}
                  aria-label={BACKGROUND_LABELS[key]}
                  onClick={() => {
                    setBackground(key);
                    setBackgroundOpen(false);
                  }}
                  style={{ animationDelay: `${index * 35}ms` }}
                  className={cn(
                    "size-7 rounded-full ring-offset-2 ring-offset-background outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:ring-offset-0",
                    STORY_BACKGROUNDS[key],
                    backgroundOpen
                      ? "motion-reduce:animate-none max-sm:animate-in max-sm:duration-200 max-sm:fill-mode-both max-sm:zoom-in-50 max-sm:fade-in max-sm:slide-in-from-top-4"
                      : "max-sm:hidden",
                  )}
                />
              ),
            )}
            {/* 고른 색. 휴대폰에서는 맨 위에 두어 펼치고 접는 단추가 된다. */}
            <button
              type="button"
              role="radio"
              aria-checked
              aria-label={BACKGROUND_LABELS[background]}
              onClick={() => setBackgroundOpen((open) => !open)}
              className={cn(
                "flex size-7 items-center justify-center rounded-full text-white ring-2 ring-foreground ring-offset-2 ring-offset-background outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:order-first max-sm:ring-white max-sm:ring-offset-0",
                STORY_BACKGROUNDS[background],
              )}
            >
              <CheckIcon
                className={cn("size-4", !backgroundOpen && "max-sm:hidden")}
                aria-hidden
              />
            </button>
          </div>
        ) : null}

        {/* 두 손가락으로 벌려도 되지만 한 손으로는 어렵다. 넓은 화면에서는 가로 막대를, 휴대폰에서는
            오른쪽 가장자리(도구 아이콘 아래)의 세로 막대를 쓴다. */}
        {activeElement && !editingText ? (
          <>
            <div className="flex w-full shrink-0 flex-col gap-1.5 max-sm:sr-only">
              <label
                htmlFor="story-element-scale"
                className="flex items-center justify-between text-xs text-muted-foreground"
              >
                <span>{ELEMENT_LABELS[activeElement]} 크기</span>
                <span>끌어서 옮기기</span>
              </label>
              <input
                id="story-element-scale"
                type="range"
                min={STORY_SCALE_MIN}
                max={STORY_SCALE_MAX}
                step={SCALE_STEP}
                value={placements[activeElement].scale}
                onChange={(event) =>
                  placeElement(activeElement, {
                    ...placements[activeElement],
                    scale: Number(event.currentTarget.value),
                  })
                }
                aria-label={`${ELEMENT_LABELS[activeElement]} 크기`}
                className="h-1 w-full cursor-pointer accent-primary"
              />
            </div>
            {/* 펼친 배경색과 자리가 겹치므로 그동안은 걷는다. */}
            {mode === "text" && backgroundOpen ? null : (
              <StoryScaleTrack
                value={placements[activeElement].scale}
                onChange={(scale) =>
                  placeElement(activeElement, {
                    ...placements[activeElement],
                    scale,
                  })
                }
              />
            )}
          </>
        ) : null}

        {cropping && image ? (
          // 고른 사진의 줄인 원본에서 자른다. 레이아웃 좌표와 달리 자르기는 파일 자체에 남기므로
          // 뷰어와 레일 축소본이 따로 위치를 계산하지 않는다.
          <ImageCropper
            file={image.base}
            previewUrl={image.baseUrl}
            aspect={9 / 16}
            maxOutputEdge={CROP_OUTPUT_EDGE}
            letterboxColor={CROP_LETTERBOX_COLOR}
            title="사진 맞추기"
            onCancel={() => setCropping(false)}
            onComplete={(cropped) => void applyCrop(cropped)}
          />
        ) : null}
      </div>

      <div className="max-sm:contents sm:flex sm:min-w-0 sm:flex-1 sm:flex-col sm:gap-5">
        <div
          role="radiogroup"
          aria-label="스토리 종류"
          className={cn(
            "grid grid-cols-2 gap-1 rounded-lg bg-muted p-1",
            MOBILE_OVERLAY_TOP,
            "max-sm:left-1/2 max-sm:w-36 max-sm:-translate-x-1/2 max-sm:rounded-full max-sm:bg-black/50",
            // 글을 쓰는 동안에는 입력 칸의 "완료"와 겹치지 않게 걷는다.
            editingText && "max-sm:hidden",
          )}
        >
          {(
            [
              ["photo", "사진", ImageIcon],
              ["text", "글", TypeIcon],
            ] as const
          ).map(([value, label, Icon]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={mode === value}
              onClick={() => changeMode(value)}
              className={cn(
                "flex h-9 items-center justify-center gap-1.5 rounded-md text-sm font-medium text-muted-foreground transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:h-8 max-sm:rounded-full max-sm:text-white/80",
                mode === value &&
                  "bg-background text-foreground shadow-sm max-sm:bg-white max-sm:text-black",
              )}
            >
              <Icon className="size-4" aria-hidden />
              {label}
            </button>
          ))}
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept={IMAGE_INPUT_ACCEPT}
          className="hidden"
          onChange={(event) => {
            void pickImage(event.currentTarget.files?.[0]);
            event.currentTarget.value = "";
          }}
        />

        {/* 도구. 휴대폰에서는 캔버스 오른쪽 위에 아이콘으로 세로로 놓는다. */}
        <div
          className={cn(
            "flex items-center gap-2 sm:flex-wrap",
            MOBILE_OVERLAY_TOP,
            "max-sm:right-2 max-sm:flex-col",
            editingText && "max-sm:hidden",
          )}
        >
          <StoryToolButton
            icon={TypeIcon}
            label={normalizedContent ? "글 수정" : "글 추가"}
            onClick={() => setEditingText(true)}
          />
          {/* 넓은 화면에서는 링크 칸이 늘 보인다. */}
          <StoryToolButton
            icon={LinkIcon}
            label="링크"
            className="sm:hidden"
            aria-expanded={linkOpen}
            onClick={() => {
              if (linkOpen) setLinkOpen(false);
              else editElement("link");
            }}
          />
          {mode === "photo" && image ? (
            <>
              <StoryToolButton
                icon={CropIcon}
                label="사진 맞추기"
                disabled={processing}
                onClick={() => setCropping(true)}
              />
              <StoryToolButton
                icon={ImagesIcon}
                label={processing ? "사진 처리 중" : "다른 사진"}
                disabled={processing}
                onClick={() => fileInputRef.current?.click()}
              />
            </>
          ) : null}
        </div>

        <div
          className={cn(
            "min-w-0 flex-col gap-2 max-sm:relative max-sm:z-10 sm:flex",
            // 틀린 주소는 접어 두지 않는다. 공유가 왜 막혔는지 보여야 한다.
            linkOpen || linkInvalid ? "flex" : "hidden",
          )}
        >
          <label
            htmlFor="story-link"
            className="text-sm font-medium max-sm:sr-only"
          >
            링크 (선택)
          </label>
          <div className="flex items-center gap-1.5">
            <Input
              ref={linkInputRef}
              id="story-link"
              type="url"
              inputMode="url"
              value={link}
              onChange={(event) => setLink(event.currentTarget.value)}
              // 휴대폰에서는 이 칸이 캔버스 아래쪽을 덮는다. 입력을 마치면 접어 링크 표시가 보이게 한다.
              onBlur={() => setLinkOpen(false)}
              onKeyDown={(event) => {
                if (!linkOpen) return;
                if (event.key === "Escape") {
                  // 창을 닫지 않고 링크 입력만 취소한다.
                  event.stopPropagation();
                  cancelLinkEdit();
                } else if (event.key === "Enter") {
                  // 공유로 넘어가지 않고 입력만 마친다.
                  event.preventDefault();
                  event.currentTarget.blur();
                }
              }}
              placeholder="https://"
              aria-invalid={linkInvalid}
              className="min-w-0 flex-1 max-sm:border-white/30 max-sm:bg-black/55 max-sm:text-white max-sm:placeholder:text-white/50"
            />
            {/* 휴대폰에서는 칸 밖을 눌러 닫을 뿐이라 되돌릴 길이 따로 필요하다. 누를 때 입력 칸이
                포커스를 잃으면 이 줄이 먼저 접혀 클릭이 사라지므로 포커스를 그대로 둔다. */}
            {linkOpen ? (
              <>
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={cancelLinkEdit}
                  className={LINK_ACTION_CLASS}
                >
                  취소
                </button>
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => linkInputRef.current?.blur()}
                  className={cn(LINK_ACTION_CLASS, "font-semibold")}
                >
                  완료
                </button>
              </>
            ) : null}
          </div>
          {linkInvalid ? (
            <p className="text-xs text-destructive max-sm:rounded max-sm:bg-black/55 max-sm:px-2 max-sm:py-1 max-sm:text-white">
              http 또는 https 주소를 입력하세요.
            </p>
          ) : null}
        </div>

        {error ? (
          <p
            role="alert"
            className="text-xs text-destructive max-sm:relative max-sm:z-10 max-sm:rounded max-sm:bg-black/55 max-sm:px-2 max-sm:py-1 max-sm:text-white"
          >
            {error}
          </p>
        ) : null}

        {/* 휴대폰에서는 공개 범위와 공유를 한 줄에 둔다. */}
        <div className="flex items-end gap-2 max-sm:relative max-sm:z-10 sm:flex-col sm:items-stretch sm:gap-5">
          {canNarrowAudience ? (
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <span
                id="story-audience"
                className="text-sm font-medium max-sm:sr-only"
              >
                공개 범위
              </span>
              <div
                role="radiogroup"
                aria-labelledby="story-audience"
                className="no-scrollbar flex gap-1.5 overflow-x-auto sm:flex-wrap sm:gap-2"
              >
                {STORY_AUDIENCES.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    role="radio"
                    aria-checked={audience === item.key}
                    onClick={() => setAudience(item.key)}
                    className={cn(
                      "shrink-0 rounded-full border px-3 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:border-white/30",
                      audience === item.key
                        ? "border-action bg-action text-action-foreground"
                        : "max-sm:bg-black/45 sm:hover:bg-accent",
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground max-sm:hidden">
                {
                  STORY_AUDIENCES.find((item) => item.key === audience)
                    ?.description
                }
              </p>
            </div>
          ) : null}

          <Button
            type="submit"
            disabled={!ready}
            className={cn("shrink-0", !canNarrowAudience && "max-sm:flex-1")}
          >
            공유
          </Button>
        </div>
      </div>
    </form>
  );
}

const SCALE_STEP = 0.05;

/**
 * 휴대폰의 세로 크기 막대. 위로 밀면 커진다. 가로 range 입력을 돌려 쓰면 터치 처리가 브라우저마다
 * 달라서 포인터를 직접 읽는다. 화면 낭독기와 키보드는 같은 값을 가진 range 입력(화면에서만 숨김)을
 * 쓰므로 이 막대는 접근성 트리에서 뺀다.
 */
function StoryScaleTrack({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  const ratio = (value - STORY_SCALE_MIN) / (STORY_SCALE_MAX - STORY_SCALE_MIN);

  function update(event: ReactPointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const next = Math.min(
      1,
      Math.max(0, 1 - (event.clientY - rect.top) / rect.height),
    );
    const scale = STORY_SCALE_MIN + next * (STORY_SCALE_MAX - STORY_SCALE_MIN);
    onChange(Math.round(scale / SCALE_STEP) * SCALE_STEP);
  }

  return (
    <div
      aria-hidden
      className="absolute right-1 bottom-20 z-10 flex h-56 w-11 touch-none justify-center py-3 sm:hidden"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        update(event);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          update(event);
        }
      }}
    >
      <div className="relative h-full w-1 rounded-full bg-white/35 shadow-[0_0_3px_rgb(0_0_0/0.5)]">
        <div
          className="absolute inset-x-0 bottom-0 rounded-full bg-white"
          style={{ height: `${ratio * 100}%` }}
        />
        <div
          className="absolute left-1/2 size-5 -translate-x-1/2 translate-y-1/2 rounded-full bg-white shadow-[0_1px_4px_rgb(0_0_0/0.5)]"
          style={{ bottom: `${ratio * 100}%` }}
        />
      </div>
    </div>
  );
}

const LINK_ACTION_CLASS =
  "shrink-0 rounded-full bg-black/55 px-3 py-2 text-sm text-white outline-none focus-visible:ring-2 focus-visible:ring-white sm:hidden";

/** 휴대폰에서 캔버스 위에 띄우는 것들의 공통 자리. 닫기 버튼(`story-rail.tsx`)과 높이가 같다. */
const MOBILE_OVERLAY_TOP =
  "max-sm:absolute max-sm:top-[max(0.5rem,env(safe-area-inset-top))] max-sm:z-10";

/**
 * 작성 창의 도구 버튼. 넓은 화면에서는 글자가 있는 테두리 버튼이고, 휴대폰에서는 캔버스 위에
 * 뜨는 둥근 아이콘 버튼이다. 이름은 화면 낭독기에 그대로 남는다.
 */
function StoryToolButton({
  icon: Icon,
  label,
  className,
  ...props
}: Omit<ComponentProps<"button">, "children" | "type"> & {
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  label: string;
}) {
  return (
    <button
      type="button"
      className={cn(
        "inline-flex shrink-0 items-center justify-center gap-1.5 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
        "max-sm:size-10 max-sm:rounded-full max-sm:bg-black/50 max-sm:text-white",
        "sm:h-8 sm:rounded-md sm:border sm:px-2.5 sm:hover:bg-accent",
        className,
      )}
      {...props}
    >
      <Icon className="size-4 max-sm:size-5" aria-hidden />
      <span className="max-sm:sr-only">{label}</span>
    </button>
  );
}

/**
 * 캔버스를 덮는 글 입력 칸. 포커스가 떠나면 닫히고 쓴 글은 놓인 자리에 보인다. 글자는 16px
 * 아래로 내려가지 않는다. 그보다 작으면 iOS가 포커스할 때 화면을 확대한다.
 */
function StoryTextEditor({
  value,
  length,
  onChange,
  onDone,
}: {
  value: string;
  /** 공백을 정리한 뒤의 글자 수. 저장되는 길이다. */
  length: number;
  onChange: (value: string) => void;
  onDone: () => void;
}) {
  return (
    <div className="absolute inset-0 z-10 flex flex-col items-center gap-[3cqw] bg-black/55 p-[5cqw] max-sm:pt-[calc(env(safe-area-inset-top)+3.75rem)]">
      <div className="flex w-full items-center justify-between text-xs text-white/80">
        <span>
          {length}/{STORY_CONTENT_MAX_LENGTH}
        </span>
        <button
          type="button"
          onClick={onDone}
          className="rounded-full px-2 py-1 text-sm font-semibold text-white outline-none focus-visible:ring-2 focus-visible:ring-white"
        >
          완료
        </button>
      </div>
      <textarea
        // 사용자가 글을 쓰려고 연 칸이다. 열리면 바로 쓸 수 있어야 한다.
        // eslint-disable-next-line jsx-a11y/no-autofocus
        autoFocus
        aria-label="글"
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        onBlur={onDone}
        onFocus={(event) => {
          // 고칠 때는 끝에서 이어 쓴다.
          const end = event.currentTarget.value.length;
          event.currentTarget.setSelectionRange(end, end);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          // Esc는 입력 칸만 닫는다. 작성 창까지 닫히면 쓰던 스토리를 잃는다.
          event.stopPropagation();
          onDone();
        }}
        maxLength={STORY_CONTENT_MAX_LENGTH}
        rows={5}
        placeholder="글을 입력하세요"
        className="w-full flex-1 resize-none bg-transparent text-center text-[max(16px,6.2cqw)] leading-[1.45] font-bold text-white outline-none placeholder:text-white/60"
      />
    </div>
  );
}

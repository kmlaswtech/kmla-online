import {
  ChevronDownIcon,
  ChevronUpIcon,
  EyeIcon,
  FileIcon,
  FilesIcon,
  FileTextIcon,
} from "lucide-react";
import { useMemo, useState } from "react";

import {
  attachmentMotionKind,
  toAttachmentDownloadUrl,
  visualDownload,
} from "~/features/posts/model/attachments";
import { useUnavailableMediaLabel } from "~/features/posts/hooks/use-media-pending";
import { formatFileSize } from "~/features/posts/model/format";
import type { PostAttachment } from "~/features/posts/model/types";
import {
  DownloadNote,
  DownloadStatus,
} from "~/shared/components/download-status";
import {
  EXPIRED_MEDIA_LABEL,
  ExpiredMediaOverlay,
} from "~/shared/components/expired-media-overlay";
import type { ViewerImage } from "~/shared/components/image-viewer";
import { MotionTile } from "~/shared/components/motion-tile";
import {
  managedDownloadLabel,
  useManagedDownload,
} from "~/shared/hooks/use-managed-download";
import { useImageViewerParam } from "~/shared/hooks/use-image-viewer-param";
import { previewDocumentOnClick } from "~/shared/lib/document-preview";
import { cn } from "~/shared/lib/utils";
import { Button } from "~/shared/ui/button";
import {
  PostAttachmentPreview,
  type PostPreviewFile,
} from "./post-attachment-preview";
import { attachmentPreviewKind } from "../model/attachment-preview";

const VISIBLE_TILE_LIMIT = 5;

/** 타일 개수별 그리드. 화면 폭이 아니라 장수가 배치를 정한다. */
function containerClass(count: number): string {
  // 한 장일 때만 위아래로 테두리를 긋는다(좌우는 카드 테두리와 겹친다). `aspect-video`는 치수를 모르는 첨부의 폴백이다.
  if (count === 1) return "aspect-video border-y";
  if (count === 2) return "grid aspect-[2/1] grid-cols-2 gap-1";
  if (count <= 4) return "grid aspect-[4/3] grid-cols-2 grid-rows-2 gap-1";
  return "grid aspect-[4/3] grid-cols-6 grid-rows-2 gap-1";
}

/** 한 장일 때 허용하는 가로세로비 범위. 16:9 고정은 세로 사진이 잘리고 원본 그대로는 9:16 캡처가 피드를 밀어내 이 범위로 자른다(하한 3:4는 폰 기본 세로비). */
const SINGLE_IMAGE_WIDEST = 16 / 9;
const SINGLE_IMAGE_TALLEST = 3 / 4;

/** 한 장일 때 컨테이너 가로세로비. 치수가 없으면 null이고 `containerClass`의 `aspect-video`가 남는다. */
function singleImageRatio(image: PostAttachment): number | null {
  if (!image.width || !image.height) return null;
  return Math.min(
    SINGLE_IMAGE_WIDEST,
    Math.max(SINGLE_IMAGE_TALLEST, image.width / image.height),
  );
}

function tileClass(count: number, index: number): string {
  if (count === 3 && index === 0) return "row-span-2";
  if (count >= 5) return index < 2 ? "col-span-3" : "col-span-2";
  return "";
}

export function PostImageGrid({
  images,
  className,
  allowOriginalTile = false,
}: {
  images: PostAttachment[];
  className?: string;
  /** 전폭 한 장짜리 타일에 한해 원본을 그린다(상세만 켬). 축소본(800px)은 그 폭에서 흐리고, 두 장부터는 충분하다. */
  allowOriginalTile?: boolean;
}) {
  const unavailableLabel = useUnavailableMediaLabel("image");
  // signed URL을 못 받은 첨부는 뷰어에 넣지 않는다. 슬라이드에 빈 칸이 생기고 좌우 이동이
  // 어긋나느니, 그리드에서만 깨진 타일로 보이는 편이 낫다.
  const viewerImages = useMemo<ViewerImage[]>(
    () =>
      images
        .filter((item) => item.signedUrl !== null)
        .map((item) => {
          const download = visualDownload(item, item.signedUrl!);
          return {
            id: item.attachment_id,
            src: item.signedUrl!,
            thumbSrc: item.thumbnailUrl ?? undefined,
            downloadSrc: download.url,
            name: download.name,
            width: item.width ?? undefined,
            height: item.height ?? undefined,
            motion: attachmentMotionKind(item) ?? undefined,
          };
        }),
    [images],
  );
  // attachment_id가 전역 유일하므로 같은 첨부가 카드와 상세에 있어도 전역 host가 하나만 연다.
  const viewer = useImageViewerParam(viewerImages, { downloadAll: true });

  if (images.length === 0) return null;

  const visible = images.slice(0, VISIBLE_TILE_LIMIT);
  const overflow = images.length - visible.length;
  // 임의의 실수라 클래스로 못 적어 인라인 스타일이 `aspect-video`를 덮는다. 치수는 업로드 때 저장해 두어 로드 후 레이아웃이 튀지 않는다.
  const singleRatio =
    visible.length === 1 ? singleImageRatio(visible[0]) : null;
  // 원본을 쓸지는 화면이 아니라 타일 크기가 정한다. 근거는 `allowOriginalTile` 주석에 있다.
  const tileUsesOriginal = allowOriginalTile && visible.length === 1;

  return (
    <div
      data-testid="post-image-grid"
      className={cn("bg-muted", containerClass(visible.length), className)}
      style={singleRatio === null ? undefined : { aspectRatio: singleRatio }}
    >
      {visible.map((item, index) => {
        const hidesOverflow = overflow > 0 && index === visible.length - 1;
        const motion = attachmentMotionKind(item);
        // 타일은 축소본을 그린다. 원본(3072px)을 받으면 보이는 픽셀의 몇 배를 내려받는다. 축소본이 없으면 원본으로 떨어지고, 뷰어는 원본을 연다. 만료된 첨부는 첫 프레임만 남는다.
        const imageSrc = item.expired
          ? item.thumbnailUrl
          : item.signedUrl &&
            (tileUsesOriginal
              ? item.signedUrl
              : (item.thumbnailUrl ?? item.signedUrl));

        return (
          <button
            key={item.attachment_id}
            type="button"
            disabled={item.signedUrl === null}
            onClick={() => viewer.open(item.attachment_id)}
            // `+N` 덮개는 aria-label에 가려 읽히지 않으니 남은 장수를 이름에 넣는다.
            aria-label={`${item.original_filename} ${
              item.expired ? EXPIRED_MEDIA_LABEL : "크게 보기"
            }${hidesOverflow ? `, ${overflow}개 더 있음` : ""}`}
            className={cn(
              "relative block h-full w-full overflow-hidden focus:outline-none",
              tileClass(visible.length, index),
            )}
          >
            {item.signedUrl && motion ? (
              <MotionTile
                kind={motion}
                src={item.signedUrl}
                poster={item.thumbnailUrl}
                alt={item.original_filename}
              />
            ) : imageSrc ? (
              <img
                src={imageSrc}
                alt={item.expired ? "" : item.original_filename}
                crossOrigin="anonymous"
                loading="lazy"
                className="h-full w-full object-cover"
              />
            ) : item.expired ? null : (
              <span className="flex h-full w-full items-center justify-center bg-muted px-2 text-center text-xs text-muted-foreground">
                {unavailableLabel}
              </span>
            )}
            {item.expired ? <ExpiredMediaOverlay /> : null}
            {hidesOverflow ? (
              <span
                aria-hidden="true"
                className="absolute inset-0 flex items-center justify-center bg-foreground/60 text-lg font-semibold text-background"
              >
                +{overflow}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

function fileIcon(mimeType: string) {
  if (mimeType === "application/pdf" || mimeType.startsWith("text/")) {
    return FileTextIcon;
  }
  return FileIcon;
}

export function PostFileList({ files }: { files: PostAttachment[] }) {
  const [expanded, setExpanded] = useState(false);
  const [preview, setPreview] = useState<PostPreviewFile | null>(null);
  const unavailableLabel = useUnavailableMediaLabel("file");
  if (files.length === 0) return null;
  const canExpand = files.length > 3;
  const visibleFiles = expanded ? files : files.slice(0, 3);

  return (
    <section className="border-t pt-2" aria-label="첨부 파일">
      <div className="flex items-center gap-2 px-1.5 pb-1.5">
        <FilesIcon
          className="size-4 text-muted-foreground"
          aria-hidden="true"
        />
        <h3 className="text-sm font-medium">첨부 파일 {files.length}개</h3>
      </div>
      <ul className="divide-y">
        {visibleFiles.map((item) => {
          const Icon = fileIcon(item.mime_type);
          const url = item.signedUrl;
          const kind = attachmentPreviewKind(item.original_filename);

          return (
            <li key={item.attachment_id} className="min-w-0">
              {url ? (
                <div className="flex min-w-0 items-center gap-1">
                  <PostFileLink
                    item={item}
                    url={url}
                    icon={<Icon aria-hidden="true" />}
                  />
                  {kind && !item.expired && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-lg"
                      className="size-11 shrink-0"
                      aria-label={`미리보기: ${item.original_filename}`}
                      onClick={() =>
                        setPreview({
                          url,
                          name: item.original_filename,
                          size: item.size_bytes,
                          kind,
                        })
                      }
                    >
                      <EyeIcon aria-hidden="true" />
                    </Button>
                  )}
                </div>
              ) : (
                <div className="flex min-w-0 items-center gap-3 px-1.5 py-2.5 text-muted-foreground">
                  <FileBadge icon={<Icon aria-hidden="true" />} />
                  <FileMeta
                    name={item.original_filename}
                    sizeBytes={item.size_bytes}
                    mimeType={item.mime_type}
                  />
                  <span className="shrink-0 text-xs">
                    {item.expired ? EXPIRED_MEDIA_LABEL : unavailableLabel}
                  </span>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {canExpand ? (
        <div className="border-t pt-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-full justify-start px-1.5"
            aria-expanded={expanded}
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? (
              <ChevronUpIcon data-icon="inline-start" />
            ) : (
              <ChevronDownIcon data-icon="inline-start" />
            )}
            {expanded ? "파일 목록 접기" : `파일 ${files.length}개 모두 보기`}
          </Button>
        </div>
      ) : null}
      {preview && (
        <PostAttachmentPreview
          file={preview}
          onClose={() => setPreview(null)}
        />
      )}
    </section>
  );
}

/** 링크 다운로드는 데스크톱에, 휴대폰은 앱이 받아 저장한다(`useManagedDownload`). */
function PostFileLink({
  item,
  url,
  icon,
}: {
  item: PostAttachment;
  url: string;
  icon: React.ReactNode;
}) {
  const download = useManagedDownload();
  const status = managedDownloadLabel(download.state);

  return (
    <a
      href={toAttachmentDownloadUrl(url, item.original_filename)}
      download={item.original_filename}
      onClick={(event) => {
        const previewed = previewDocumentOnClick(event, {
          url,
          downloadUrl: event.currentTarget.href,
          fileName: item.original_filename,
        });
        if (previewed) return;
        download.handleClick(event, [
          { url, fileName: item.original_filename },
        ]);
      }}
      aria-label={`${status ?? "내려받기"}: ${item.original_filename}`}
      aria-busy={download.state.status === "loading" || undefined}
      className="group flex min-w-0 flex-1 items-center gap-3 rounded-md px-1.5 py-2.5 transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <FileBadge icon={icon} />
      <FileMeta
        name={item.original_filename}
        sizeBytes={item.size_bytes}
        mimeType={item.mime_type}
        note={<DownloadNote state={download.state} />}
      />
      <DownloadStatus
        state={download.state}
        className="group-hover:text-foreground"
      />
    </a>
  );
}

function FileBadge({ icon }: { icon: React.ReactNode }) {
  return (
    <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground [&>svg]:size-4.5">
      {icon}
    </span>
  );
}

function FileMeta({
  name,
  sizeBytes,
  mimeType,
  note,
}: {
  name: string;
  sizeBytes: number;
  mimeType: string;
  note?: React.ReactNode;
}) {
  const typeLabel = mimeType === "application/pdf" ? "PDF" : "파일";
  return (
    <div className="min-w-0 flex-1">
      <p className="truncate text-sm font-medium" title={name}>
        {name}
      </p>
      <p className="text-xs text-muted-foreground">
        {typeLabel} · {formatFileSize(sizeBytes)}
      </p>
      {note}
    </div>
  );
}

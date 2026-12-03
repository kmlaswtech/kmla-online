import { XIcon } from "lucide-react";
import { useEffect, useState, type ComponentType } from "react";
import {
  DownloadNote,
  DownloadStatus,
} from "~/shared/components/download-status";
import {
  managedDownloadLabel,
  useManagedDownload,
} from "~/shared/hooks/use-managed-download";
import { Button, buttonVariants } from "~/shared/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "~/shared/ui/dialog";
import {
  MAX_ATTACHMENT_PREVIEW_BYTES,
  type AttachmentPreviewKind,
} from "../model/attachment-preview";
import { toAttachmentDownloadUrl } from "../model/attachments";

export interface PostPreviewFile {
  url: string;
  name: string;
  size: number;
  kind: AttachmentPreviewKind;
}

function AttachmentPreviewBody({ file }: { file: PostPreviewFile }) {
  const [load, setLoad] = useState<
    | { status: "loading" | "failed" }
    | { status: "ready"; Preview: ComponentType<{ url: string; name: string }> }
  >({ status: "loading" });

  useEffect(() => {
    let active = true;
    const request =
      file.kind === "excel"
        ? import("./post-excel-preview")
        : import("./post-pdf-preview");
    void request
      .catch(() => null)
      .then((module) => {
        if (!active) return;
        setLoad(
          module
            ? { status: "ready", Preview: module.default }
            : { status: "failed" },
        );
      });
    return () => {
      active = false;
    };
  }, [file.kind]);

  if (load.status === "ready") {
    return <load.Preview url={file.url} name={file.name} />;
  }
  if (load.status === "failed") {
    return (
      <p role="alert">
        미리보기를 열 수 없어요. 파일을 내려받아 확인해 주세요.
      </p>
    );
  }
  return <p role="status">미리보기를 불러오는 중…</p>;
}

export function PostAttachmentPreview({
  file,
  onClose,
}: {
  file: PostPreviewFile;
  onClose: () => void;
}) {
  const download = useManagedDownload();

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="flex h-[88dvh] max-w-[calc(100%-1rem)] flex-col gap-3 p-3 sm:max-w-4xl sm:p-4"
      >
        <div className="flex min-w-0 items-center gap-2 border-b pb-2">
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate" title={file.name}>
              {file.name}
            </DialogTitle>
            <DownloadNote state={download.state} />
          </div>
          <a
            href={toAttachmentDownloadUrl(file.url, file.name)}
            download={file.name}
            className={buttonVariants({
              variant: "ghost",
              size: "sm",
              className: "min-h-11 min-w-11 shrink-0",
            })}
            aria-label={managedDownloadLabel(download.state) ?? "파일 내려받기"}
            aria-busy={download.state.status === "loading" || undefined}
            onClick={(event) =>
              download.handleClick(event, [
                { url: file.url, fileName: file.name },
              ])
            }
          >
            <DownloadStatus state={download.state} />
          </a>
          <DialogClose
            render={
              <Button
                variant="ghost"
                size="icon"
                className="size-11 shrink-0"
                aria-label="미리보기 닫기"
              />
            }
          >
            <XIcon />
          </DialogClose>
        </div>
        {file.size > MAX_ATTACHMENT_PREVIEW_BYTES[file.kind] ? (
          <p role="alert">파일이 너무 커요. 내려받아 확인해 주세요.</p>
        ) : (
          <AttachmentPreviewBody key={file.kind} file={file} />
        )}
      </DialogContent>
    </Dialog>
  );
}

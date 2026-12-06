import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
  type RenderTask,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { useEffect, useRef, useState } from "react";
import { Button } from "~/shared/ui/button";
import { fetchAttachmentPreview } from "../data/attachment-preview";
import { MAX_ATTACHMENT_PREVIEW_BYTES } from "../model/attachment-preview";

GlobalWorkerOptions.workerSrc = workerUrl;
const PDF_ASSET_PATH = `${import.meta.env.BASE_URL}pdf-preview/`;

export default function PostPdfPreview({ url }: { url: string }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [paintedPage, setPaintedPage] = useState(0);
  const [failedPage, setFailedPage] = useState(0);
  const [failed, setFailed] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    let task: PDFDocumentLoadingTask | undefined;
    async function load() {
      try {
        const bytes = await fetchAttachmentPreview(
          url,
          MAX_ATTACHMENT_PREVIEW_BYTES.pdf,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        task = getDocument({
          data: bytes,
          canvasMaxAreaInBytes: 16 * 1024 * 1024,
          cMapUrl: `${PDF_ASSET_PATH}cmaps/`,
          cMapPacked: true,
          iccUrl: `${PDF_ASSET_PATH}iccs/`,
          standardFontDataUrl: `${PDF_ASSET_PATH}standard_fonts/`,
          wasmUrl: `${PDF_ASSET_PATH}wasm/`,
        });
        const document = await task.promise;
        if (!controller.signal.aborted) setPdf(document);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => {
      controller.abort();
      void task?.destroy().catch(() => undefined);
    };
  }, [url]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!pdf || !canvas) return;
    let active = true;
    let rendering: RenderTask | undefined;
    async function draw(document: PDFDocumentProxy, target: HTMLCanvasElement) {
      try {
        const source = await document.getPage(page);
        if (!active) return;
        const base = source.getViewport({ scale: 1 });
        const viewport = source.getViewport({
          scale: Math.min(1400 / base.width, 2000 / base.height),
        });
        target.width = Math.ceil(viewport.width);
        target.height = Math.ceil(viewport.height);
        rendering = source.render({ canvas: target, viewport });
        await rendering.promise;
        if (active) setPaintedPage(page);
      } catch {
        if (active) setFailedPage(page);
      }
    }
    void draw(pdf, canvas);
    return () => {
      active = false;
      rendering?.cancel();
    };
  }, [page, pdf]);

  function turnPage(next: number) {
    setPaintedPage(0);
    setFailedPage(0);
    setPage(next);
    scrollerRef.current?.scrollTo(0, 0);
  }

  if (failed)
    return (
      <p role="alert">
        미리보기를 열 수 없어요. 파일을 내려받아 확인해 주세요.
      </p>
    );
  if (!pdf) return <p role="status">미리보기를 불러오는 중…</p>;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div
        ref={scrollerRef}
        className="min-h-0 flex-1 overflow-auto rounded-md border bg-muted"
      >
        {failedPage === page ? (
          <p role="alert" className="p-3">
            이 페이지를 표시할 수 없어요.
          </p>
        ) : (
          <>
            {paintedPage !== page && (
              <p role="status" className="p-3">
                페이지를 불러오는 중…
              </p>
            )}
            <canvas
              key={page}
              ref={canvasRef}
              role="img"
              aria-label={`PDF ${page}페이지`}
              hidden={paintedPage !== page}
              className="mx-auto h-auto max-w-full bg-white"
            />
          </>
        )}
      </div>
      {pdf.numPages > 1 && (
        <nav
          aria-label="PDF 페이지 이동"
          className="flex items-center justify-center gap-4"
        >
          <Button
            type="button"
            size="icon"
            variant="outline"
            aria-label="이전 페이지"
            disabled={page <= 1}
            onClick={() => turnPage(page - 1)}
          >
            <ChevronLeftIcon />
          </Button>
          <span aria-live="polite" className="text-xs tabular-nums">
            {page} / {pdf.numPages}
          </span>
          <Button
            type="button"
            size="icon"
            variant="outline"
            aria-label="다음 페이지"
            disabled={page >= pdf.numPages}
            onClick={() => turnPage(page + 1)}
          >
            <ChevronRightIcon />
          </Button>
        </nav>
      )}
    </div>
  );
}

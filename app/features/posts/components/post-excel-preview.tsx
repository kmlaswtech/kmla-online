/* oxlint-disable jsx-a11y/no-noninteractive-tabindex -- The sheet's scrollable region needs keyboard focus. */
import { useEffect, useRef, useState } from "react";
import { fetchAttachmentPreview } from "../data/attachment-preview";
import {
  MAX_ATTACHMENT_PREVIEW_BYTES,
  type ExcelPreview,
} from "../model/attachment-preview";

export default function PostExcelPreview({
  url,
  name,
}: {
  url: string;
  name: string;
}) {
  const workerRef = useRef<Worker | null>(null);
  const [preview, setPreview] = useState<ExcelPreview | null>(null);
  const [sheet, setSheet] = useState("");
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let worker: Worker | undefined;
    const showFailure = () => {
      if (controller.signal.aborted) return;
      setFailed(true);
      setLoading(false);
    };

    async function load() {
      try {
        const bytes = await fetchAttachmentPreview(
          url,
          MAX_ATTACHMENT_PREVIEW_BYTES.excel,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        worker = new Worker(
          new URL("../data/excel-preview.worker.ts", import.meta.url),
          { type: "module" },
        );
        workerRef.current = worker;
        worker.onmessage = (event: MessageEvent<ExcelPreview | null>) => {
          if (controller.signal.aborted) return;
          if (!event.data) return showFailure();
          const result = event.data;
          setPreview(result);
          setSheet((selected) => selected || result.sheets[0] || "");
          setLoading(false);
        };
        worker.onerror = showFailure;
        worker.postMessage({ bytes, name }, [bytes]);
      } catch {
        showFailure();
      }
    }
    void load();
    return () => {
      controller.abort();
      worker?.terminate();
      workerRef.current = null;
    };
  }, [name, url]);

  if (failed)
    return (
      <p role="alert">
        미리보기를 열 수 없어요. 파일을 내려받아 확인해 주세요.
      </p>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {preview && preview.sheets.length > 1 && (
        <select
          aria-label="시트"
          className="h-10 max-w-full self-start rounded-md border bg-background px-2 text-base"
          value={sheet}
          disabled={loading}
          onChange={(event) => {
            const selected = event.target.value;
            setSheet(selected);
            setLoading(true);
            workerRef.current?.postMessage({ sheet: selected });
          }}
        >
          {preview.sheets.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      )}
      {loading ? (
        <p role="status">미리보기를 불러오는 중…</p>
      ) : preview?.rows.length ? (
        <>
          <div
            className="min-h-0 flex-1 overflow-auto rounded-md border"
            tabIndex={0}
            role="region"
            aria-label="시트 내용"
          >
            <table
              className="w-max min-w-full border-collapse text-sm"
              aria-label={sheet}
            >
              <tbody>
                {preview.rows.map((row, rowIndex) => (
                  <tr key={rowIndex} className="even:bg-muted/40">
                    {row.map((cell, columnIndex) => (
                      <td
                        key={columnIndex}
                        className="max-w-64 min-w-12 border-r border-b px-2 py-1.5 align-top break-words whitespace-pre-wrap last:border-r-0"
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preview.clipped && (
            <p className="text-xs text-muted-foreground">
              일부 셀만 표시해요. 전체 내용은 파일을 내려받아 확인해 주세요.
            </p>
          )}
        </>
      ) : (
        <p className="text-muted-foreground">표시할 셀이 없어요.</p>
      )}
    </div>
  );
}

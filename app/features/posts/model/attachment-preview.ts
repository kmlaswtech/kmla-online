export type AttachmentPreviewKind = "excel" | "pdf";

export function attachmentPreviewKind(
  name: string,
): AttachmentPreviewKind | null {
  if (/\.xlsx?$/i.test(name)) return "excel";
  if (/\.pdf$/i.test(name)) return "pdf";
  return null;
}

export const MAX_ATTACHMENT_PREVIEW_BYTES = {
  excel: 16 * 1024 * 1024,
  pdf: 32 * 1024 * 1024,
};

export interface ExcelPreview {
  sheets: string[];
  rows: string[][];
  clipped: boolean;
}

import { read, utils, type CellObject } from "xlsx";
import type { ExcelPreview } from "../model/attachment-preview";

const MAX_ROWS = 200;
const MAX_COLUMNS = 40;
const MAX_CELL_LENGTH = 1024;
const XLS_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const XLSX_MAGIC = [0x50, 0x4b, 0x03, 0x04];

let bytes: ArrayBuffer;
let visibleSheets: string[];

self.onmessage = (
  event: MessageEvent<{ bytes: ArrayBuffer; name: string } | { sheet: string }>,
) => {
  try {
    const input = event.data;
    const options = {
      sheetRows: MAX_ROWS,
      cellFormula: false,
      cellHTML: false,
    };
    if ("bytes" in input) {
      const magic = /\.xlsx$/i.test(input.name) ? XLSX_MAGIC : XLS_MAGIC;
      const header = new Uint8Array(
        input.bytes,
        0,
        Math.min(input.bytes.byteLength, magic.length),
      );
      if (!magic.every((byte, index) => header[index] === byte)) {
        throw new Error("Excel format mismatch");
      }
      bytes = input.bytes;
      const book = read(bytes, { ...options, sheets: 0 });
      visibleSheets = book.SheetNames.filter(
        (_, index) => !book.Workbook?.Sheets?.[index]?.Hidden,
      );
    }

    const sheet = "sheet" in input ? input.sheet : visibleSheets[0];
    const result: ExcelPreview = {
      sheets: visibleSheets,
      rows: [],
      clipped: false,
    };
    if (sheet && visibleSheets.includes(sheet)) {
      const page = read(bytes, { ...options, sheets: sheet }).Sheets[sheet];
      const ref = page?.["!ref"];
      if (ref) {
        const range = utils.decode_range(ref);
        const endRow = Math.min(range.e.r, range.s.r + MAX_ROWS - 1);
        const endColumn = Math.min(range.e.c, range.s.c + MAX_COLUMNS - 1);
        result.clipped =
          Boolean(page["!fullref"] && page["!fullref"] !== ref) ||
          endRow < range.e.r ||
          endColumn < range.e.c;
        for (let row = range.s.r; row <= endRow; row++) {
          const cells: string[] = [];
          for (let column = range.s.c; column <= endColumn; column++) {
            const cell = page[utils.encode_cell({ r: row, c: column })] as
              CellObject | undefined;
            const text = cell ? utils.format_cell(cell) : "";
            cells.push(
              text.length > MAX_CELL_LENGTH
                ? `${text.slice(0, MAX_CELL_LENGTH)}…`
                : text,
            );
          }
          result.rows.push(cells);
        }
      }
    }
    self.postMessage(result);
  } catch {
    self.postMessage(null);
  }
};

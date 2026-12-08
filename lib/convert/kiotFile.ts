import * as XLSX from "xlsx";
import { parseCost } from "@/lib/waybill/kiotMap";
import type { ConvertInputRow, KiotLine } from "./kiotConvert";

// The Excel side of the report → Kiot conversion (see kiotConvert.ts for the rules).

const TITLES = {
  code: ["mã kiot", "ma kiot"],
  quantity: ["sl", "số lượng", "so luong"],
  amount: ["số tiền thanh toán", "so tien thanh toan"],
} as const;

const MISSING_NAMES = { code: "Mã Kiot", quantity: "SL", amount: "Số tiền thanh toán" } as const;

const title = (cell: unknown) => String(cell ?? "").normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

// A number as the cell holds it, or as text written the way the sheets write money ("75.571").
// null for an empty cell and for anything that is not a number.
function toNumber(cell: unknown): number | null {
  if (typeof cell === "number") return Number.isFinite(cell) ? cell : null;
  const text = String(cell ?? "").trim();
  return text === "" ? null : parseCost(text);
}

export interface ReadReport {
  rows: ConvertInputRow[];
  // The names of the columns the file does not have; `rows` is empty then.
  missingColumns: string[];
}

// The rows of the first sheet of the report. The columns are found by their titles (the report
// has many others), in the first rows of the sheet, so a title line above them does no harm.
// A row's number is its line in the sheet.
export function readReportRows(buffer: Buffer): ReadReport {
  const workbook = XLSX.read(buffer, { type: "buffer" });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const grid = sheet ? XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: "" }) : [];

  const find = (names: readonly string[], titles: string[]) => titles.findIndex((value) => names.includes(value));
  let headerAt = -1;
  let columns = { code: -1, quantity: -1, amount: -1 };
  // The first of the top rows that has any of the three titles is the title row.
  for (let index = 0; index < Math.min(grid.length, 10); index++) {
    const titles = grid[index].map(title);
    const found = { code: find(TITLES.code, titles), quantity: find(TITLES.quantity, titles), amount: find(TITLES.amount, titles) };
    if (found.code >= 0 || found.quantity >= 0 || found.amount >= 0) {
      headerAt = index;
      columns = found;
      break;
    }
  }

  const missingColumns = (Object.keys(MISSING_NAMES) as (keyof typeof MISSING_NAMES)[]).filter((key) => columns[key] < 0).map((key) => MISSING_NAMES[key]);
  if (headerAt < 0 || missingColumns.length > 0) {
    return { rows: [], missingColumns: headerAt < 0 ? Object.values(MISSING_NAMES) : missingColumns };
  }

  const rows: ConvertInputRow[] = [];
  grid.slice(headerAt + 1).forEach((cells, offset) => {
    // A line with nothing in the three columns is a blank line, not a row to report on.
    if ([columns.code, columns.quantity, columns.amount].every((column) => String(cells[column] ?? "").trim() === "")) return;
    rows.push({
      rowNumber: headerAt + offset + 2,
      maKiot: String(cells[columns.code] ?? "").trim(),
      quantity: toNumber(cells[columns.quantity]),
      amount: toNumber(cells[columns.amount]),
    });
  });
  return { rows, missingColumns: [] };
}

// The columns of Kiot's import template (ImportProductTemplate), in its order.
const KIOT_COLUMNS = [
  "Mã hàng", "Tên hàng", "Đơn giá", "Giảm giá", "Giảm giá %", "Số lượng", "Serial/Imei",
  "Mã khách hàng", "Tên khách hàng", "Số điện thoại", "Loại khách", "Địa chỉ", "Khu vực", "Phường xã",
] as const;

export const KIOT_SHEET_NAME = "ImportProductTemplate";

// The Kiot import file: one line per Mã hàng with its price and quantity, and the customer code
// on each line when there is one. Every other column is left empty.
export function buildKiotWorkbook(lines: readonly KiotLine[], customerCode: string): Buffer {
  const code = customerCode.trim();
  const cells = lines.map((line) => {
    const cell: (string | number)[] = KIOT_COLUMNS.map(() => "");
    cell[0] = line.code;
    cell[2] = line.unitPrice;
    cell[5] = line.quantity;
    cell[7] = code;
    return cell;
  });
  const sheet = XLSX.utils.aoa_to_sheet([[...KIOT_COLUMNS], ...cells]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, KIOT_SHEET_NAME);
  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

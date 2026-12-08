import { describe, it, expect } from "vitest";
import { NextRequest } from "next/server";
import * as XLSX from "xlsx";
import { POST } from "@/app/api/convert/kiot/route";

function workbookOf(rows: unknown[][]): Buffer {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), "Báo cáo");
  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

function upload(buffer: Buffer | null, fields: Record<string, string> = {}) {
  const formData = new FormData();
  if (buffer) formData.append("file", new File([new Uint8Array(buffer)], "bao-cao-2026-12-07.xlsx"));
  for (const [key, value] of Object.entries(fields)) formData.append(key, value);
  return new NextRequest("http://localhost/api/convert/kiot", { method: "POST", body: formData });
}

const REPORT = workbookOf([
  ["Mã đơn hàng", "SL", "Mã Kiot", "Số tiền thanh toán"],
  ["A1", 1, "HopMuc12A", 75000],
  ["A2", 1, "HopMuc12A+TrongMuc12A*2", 104000],
  ["A3", 1, "", 5000],
  ["A4", 1, "GangTay*2", 9118],
]);

describe("POST /api/convert/kiot", () => {
  it("converts the report: the lines, the totals to check, what was skipped, and the Kiot file", async () => {
    const response = await POST(upload(REPORT, { customerCode: "FURNI", round: "1" }));

    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.totals).toMatchObject({ inputRows: 3, inputAmount: 75000 + 104000 + 9118, skippedRows: 1, skippedAmount: 5000, outputLines: 3 });
    expect(json.lines.map((line: { code: string }) => line.code)).toEqual(["HopMuc12A", "TrongMuc12A", "GangTay"]);
    expect(json.skipped).toEqual([expect.objectContaining({ rowNumber: 4, reason: "no-code" })]);
    expect(json.combos).toEqual([expect.objectContaining({ code: "HopMuc12A+TrongMuc12A*2", split: true })]);
    expect(json.fileName).toMatch(/^kiot-import-\d{4}-\d{2}-\d{2}\.xlsx$/);

    const workbook = XLSX.read(Buffer.from(json.fileBase64, "base64"), { type: "buffer" });
    const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets.ImportProductTemplate, { header: 1, defval: "" });
    expect(rows.slice(1).map((row) => [row[0], row[2], row[5], row[7]])).toEqual([
      ["HopMuc12A", 75000, 2, "FURNI"],
      ["TrongMuc12A", 14500, 2, "FURNI"],
      ["GangTay", 4559, 2, "FURNI"],
    ]);
  });

  it("keeps the decimals of a price when rounding is off", async () => {
    const json = await (await POST(upload(REPORT, { round: "0" }))).json();

    expect(json.lines[2].unitPrice).toBe(9118 / 2);
    expect(json.totals.roundingDifference).toBeCloseTo(0, 6);
  });

  it("answers 400 when there is no file, when it is not an Excel file, and when a column is missing", async () => {
    expect((await POST(upload(null))).status).toBe(400);

    const notExcel = await POST(upload(Buffer.from("just some text, not a workbook")));
    expect(notExcel.status).toBe(400);

    const missing = await POST(upload(workbookOf([["Mã Kiot", "SL"], ["A", 1]])));
    expect(missing.status).toBe(400);
    expect((await missing.json()).missingColumns).toEqual(["Số tiền thanh toán"]);
  });
});

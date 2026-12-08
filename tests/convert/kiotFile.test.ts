import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";
import { buildKiotWorkbook, readReportRows } from "@/lib/convert/kiotFile";

function workbookOf(rows: unknown[][], sheetName = "Báo cáo"): Buffer {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), sheetName);
  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

describe("readReportRows", () => {
  it("finds Mã Kiot, SL and Số tiền thanh toán by their titles among the other columns of the report", () => {
    const buffer = workbookOf([
      ["Mã đơn hàng", "Tên sản phẩm", "SL", "SKU", "Mã Kiot", "Giá cần thu về", "Số tiền thanh toán"],
      ["A1", "Hộp mực", 2, "S1", "HopMuc12A", 80000, 151142],
      ["A2", "Hộp mực", 1, "S1", "HopMuc12A*2", 80000, ""],
    ]);

    const { rows, missingColumns } = readReportRows(buffer);

    expect(missingColumns).toEqual([]);
    expect(rows).toEqual([
      { rowNumber: 2, maKiot: "HopMuc12A", quantity: 2, amount: 151142 },
      { rowNumber: 3, maKiot: "HopMuc12A*2", quantity: 1, amount: null },
    ]);
  });

  it("reads numbers written as text the way the sheets write money, and takes Số lượng as SL", () => {
    const buffer = workbookOf([
      ["Mã Kiot", "Số lượng", "Số tiền thanh toán"],
      ["A", "3", "75.571"],
      ["B", "1", " 18954 "],
      ["C", "x", "abc"],
    ]);

    const { rows } = readReportRows(buffer);

    expect(rows.map((row) => [row.quantity, row.amount])).toEqual([[3, 75571], [1, 18954], [null, null]]);
  });

  it("names the columns it cannot find", () => {
    const buffer = workbookOf([["Mã Kiot", "SL"], ["A", 1]]);

    const { rows, missingColumns } = readReportRows(buffer);

    expect(missingColumns).toEqual(["Số tiền thanh toán"]);
    expect(rows).toEqual([]);
  });

  it("finds the titles when a title row comes first", () => {
    const buffer = workbookOf([["Báo cáo tuần 49"], [], ["Mã Kiot", "SL", "Số tiền thanh toán"], ["A", 1, 100]]);

    expect(readReportRows(buffer).rows).toEqual([{ rowNumber: 4, maKiot: "A", quantity: 1, amount: 100 }]);
  });
});

describe("buildKiotWorkbook", () => {
  it("writes the Kiot import template: its title row, one line per Mã hàng, the customer code on each", () => {
    const buffer = buildKiotWorkbook(
      [
        { code: "HopMuc12A", quantity: 3, amount: 227000, unitPrice: 75667 },
        { code: "TrongMuc12A", quantity: 2, amount: 29000, unitPrice: 14500 },
      ],
      "FURNI"
    );

    const workbook = XLSX.read(buffer, { type: "buffer" });
    expect(workbook.SheetNames).toEqual(["ImportProductTemplate"]);
    const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets.ImportProductTemplate, { header: 1, defval: "" });
    expect(rows[0]).toEqual([
      "Mã hàng", "Tên hàng", "Đơn giá", "Giảm giá", "Giảm giá %", "Số lượng", "Serial/Imei",
      "Mã khách hàng", "Tên khách hàng", "Số điện thoại", "Loại khách", "Địa chỉ", "Khu vực", "Phường xã",
    ]);
    expect(rows[1]).toEqual(["HopMuc12A", "", 75667, "", "", 3, "", "FURNI", "", "", "", "", "", ""]);
    expect(rows[2]).toEqual(["TrongMuc12A", "", 14500, "", "", 2, "", "FURNI", "", "", "", "", "", ""]);
    expect(rows).toHaveLength(3);
  });

  it("leaves the customer code empty when none is given", () => {
    const buffer = buildKiotWorkbook([{ code: "A", quantity: 1, amount: 10, unitPrice: 10 }], "");

    const rows = XLSX.utils.sheet_to_json<unknown[]>(XLSX.read(buffer, { type: "buffer" }).Sheets.ImportProductTemplate, { header: 1, defval: "" });
    expect(rows[1][7]).toBe("");
  });
});

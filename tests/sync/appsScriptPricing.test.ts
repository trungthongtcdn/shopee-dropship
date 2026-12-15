import { describe, it, expect } from "vitest";
import { loadScripts, makeSheet } from "../helpers/appsScript";

const HEADERS = ["STT", "MÃ PHÂN LOẠI (SKU)", "MÃ KIOT", "GIÁ CẦN THU VỀ"];
const ROW = [1, "336051145727", "TyHoi_D100", 48750];

const run = (name: string, grid: unknown[][] = [HEADERS, ROW]) => {
  const script = loadScripts(["PricingSync.gs"], { sheets: [makeSheet("thanh toán", [["x"]]), makeSheet(name, grid)] });
  return { script, sync: () => script.run("syncPricing()") };
};

describe("PricingSync.gs", () => {
  it.each(["THÔNG TIN HÀNG HOÁ", "1.THÔNG TIN HÀNG HOÁ", "2. Thông tin hàng hoá "])("pushes the price tab named %s", (name) => {
    const { script, sync } = run(name);

    sync();

    const [row] = script.callFor("sku_pricing")[0].body.rows;
    expect(row.rowIndex).toBe(2);
    expect(row.data["GIÁ CẦN THU VỀ"]).toBe(48750);
  });

  it("fails the run, sending nothing, when the price tab is gone", () => {
    const { script, sync } = run("Bảng giá mới");

    expect(sync).toThrow("sheet not found");
    expect(script.calls).toEqual([]);
    expect(script.props.last_error).toContain("sheet not found");
  });

  it("fails the run when a column the server reads is missing, or the tab has no rows", () => {
    const noPrice = run("1.THÔNG TIN HÀNG HOÁ", [["STT", "MÃ PHÂN LOẠI (SKU)", "MÃ KIOT", "GIÁ"], ROW]);
    expect(noPrice.sync).toThrow("GIÁ CẦN THU VỀ");

    const empty = run("1.THÔNG TIN HÀNG HOÁ", [HEADERS]);
    expect(empty.sync).toThrow("no rows");
    expect([...noPrice.script.calls, ...empty.script.calls]).toEqual([]);
  });

  // A US-locale workbook stores a typed 03/11/2026 as 11 March, but still shows 03/11/2026.
  it("sends the date a price applies from as the sheet shows it", () => {
    const sheet = makeSheet("THÔNG TIN HÀNG HOÁ", [[...HEADERS, "THỜI GIAN ÁP DỤNG"], [...ROW, new Date("2026-03-11T00:00:00+07:00")]], {
      "2:5": "03/11/2026",
    });
    const script = loadScripts(["PricingSync.gs"], { sheets: [sheet] });

    script.run("syncPricing()");

    const [row] = script.callFor("sku_pricing")[0].body.rows;
    expect(row.data["THỜI GIAN ÁP DỤNG"]).toBe("03/11/2026");
    expect(row.data["GIÁ CẦN THU VỀ"]).toBe(48750);
  });
});

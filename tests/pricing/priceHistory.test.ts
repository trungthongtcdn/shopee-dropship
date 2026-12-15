import { describe, it, expect } from "vitest";
import { BASE_DATE, priceOn, recordPrice, sheetDateText, type PricePoint } from "@/lib/pricing/priceHistory";

const base: PricePoint = { effectiveFrom: BASE_DATE, collectPrice: 100, sheetDate: "" };
const changed: PricePoint = { effectiveFrom: "2026-12-15", collectPrice: 120, sheetDate: "" };

function seen(price: number, today = "2026-12-20", sheetDate = "") {
  return { price, today, sheetDate };
}

describe("recordPrice", () => {
  it("starts a SKU's history with a price that covers every earlier order", () => {
    expect(recordPrice([], seen(100))).toEqual([base]);
  });

  it("keeps the history as it is while the price does not change", () => {
    expect(recordPrice([base, changed], seen(120))).toEqual([base, changed]);
  });

  it("dates a new price from the day it is first seen", () => {
    expect(recordPrice([base], seen(120, "2026-12-15"))).toEqual([base, changed]);
  });

  it("dates a new price from the sheet's date when one is newly written", () => {
    expect(recordPrice([base], seen(120, "2026-12-15", "2026-11-03"))).toEqual([
      base,
      { effectiveFrom: "2026-11-03", collectPrice: 120, sheetDate: "2026-11-03" },
    ]);
  });

  it("moves the latest change to a date written into the sheet afterwards, earlier or later", () => {
    expect(recordPrice([base, changed], seen(120, "2026-12-20", "2026-11-03"))).toEqual([
      base,
      { effectiveFrom: "2026-11-03", collectPrice: 120, sheetDate: "2026-11-03" },
    ]);
    expect(recordPrice([base, changed], seen(120, "2026-12-20", "2026-12-18"))).toEqual([
      base,
      { effectiveFrom: "2026-12-18", collectPrice: 120, sheetDate: "2026-12-18" },
    ]);
  });

  it("ignores a date left over from an earlier change", () => {
    const earlier = { effectiveFrom: "2026-11-03", collectPrice: 120, sheetDate: "2026-11-03" };

    expect(recordPrice([base, earlier], seen(130, "2026-12-20", "2026-11-03"))).toEqual([
      base,
      earlier,
      { effectiveFrom: "2026-12-20", collectPrice: 130, sheetDate: "2026-11-03" },
    ]);
  });

  it("keeps only the last price of a day, and drops a change undone the same day", () => {
    expect(recordPrice([base, changed], seen(125, "2026-12-15"))).toEqual([base, { ...changed, collectPrice: 125 }]);
    expect(recordPrice([base, changed], seen(100, "2026-12-15"))).toEqual([base]);
  });

  it("does not move the only price a SKU has ever had", () => {
    expect(recordPrice([base], seen(100, "2026-12-20", "2026-11-03"))).toEqual([{ ...base, sheetDate: "2026-11-03" }]);
  });
});

describe("priceOn", () => {
  it("gives the price in force on the order's day", () => {
    expect(priceOn([base, changed], "2026-12-14")).toBe(100);
    expect(priceOn([changed, base], "2026-12-15")).toBe(120);
  });

  it("gives the latest price to an order without a date, and nothing without history", () => {
    expect(priceOn([base, changed], null)).toBe(120);
    expect(priceOn([], "2026-12-15")).toBeNull();
  });
});

describe("sheetDateText", () => {
  it("reads a date cell and a typed day/month/year as the Vietnamese date", () => {
    expect(sheetDateText("2026-11-02T17:00:00.000Z")).toBe("2026-11-03");
    expect(sheetDateText("3/11/2026")).toBe("2026-11-03");
    expect(sheetDateText("03/11/26")).toBe("2026-11-03");
  });

  it("reads a typed day-month-year with dashes the same way", () => {
    expect(sheetDateText("03-11-2026")).toBe("2026-11-03");
    expect(sheetDateText("26-10-2026")).toBe("2026-10-26");
    expect(sheetDateText("3-11-26")).toBe("2026-11-03");
    expect(sheetDateText("31-02-2026")).toBe("");
  });

  it("reads anything that is not a full date as no date", () => {
    expect(sheetDateText(undefined)).toBe("");
    expect(sheetDateText("")).toBe("");
    expect(sheetDateText("3/11")).toBe("");
    expect(sheetDateText("từ tuần sau")).toBe("");
    expect(sheetDateText(45000)).toBe("");
    expect(sheetDateText("31/2/2026")).toBe("");
  });
});

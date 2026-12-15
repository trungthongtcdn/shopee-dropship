import { describe, it, expect } from "vitest";
import { buildReportRows, type ReportOrderInput, type ReportProductInput } from "@/lib/report/buildReport";
import { paidInFullBefore } from "@/lib/report/paidInFull";

function order(overrides: Partial<ReportOrderInput> = {}): ReportOrderInput {
  return {
    id: 1,
    shopeeOrderId: "SP001",
    orderDate: new Date("2026-11-01T05:00:00Z"),
    status: "Hoàn thành",
    trackingCode: "SPXVN001",
    productName: "Listing A",
    categoryName: "5 Bánh Xe",
    lineQuantity: 1,
    sentAt: null,
    sendStatus: null,
    paidAt: null,
    cancelReceivedAt: null,
    defectRate: null,
    cancelReceiptStatus: null,
    cancelComplaintNote: null,
    note: null,
    luanCheck: false,
    paidAmountOverride: null,
    ...overrides,
  };
}

const product: ReportProductInput = { productName: "Listing A", categoryName: "5 Bánh Xe", sku: "A", kiotCode: "Bo_05", collectPrice: 100 };
const payment = (amount: number | null, shopeeOrderId = "SP001") => ({ shopeeOrderId, sku: "A", amount });

describe("orders placed before the paid-in-full date", () => {
  it("count as matched even when the money is far from the price", () => {
    const [row] = buildReportRows([order()], [product], [payment(50)], new Map(), { paidInFullBefore: "2026-11-10" });

    expect(row.paymentMatch).toBe("matched");
    // The figures stay as they are: only the verdict changes.
    expect(row.amountDue).toBe(100);
    expect(row.amountPaid).toBe(50);
    expect(row.diffPercent).toBeCloseTo(-0.5, 5);
  });

  it("also count an overpayment as matched", () => {
    const [row] = buildReportRows([order()], [product], [payment(160)], new Map(), { paidInFullBefore: "2026-11-10" });

    expect(row.paymentMatch).toBe("matched");
  });

  it("judge the order by its Vietnamese day: the 9th at 23:30 is before the 10th, the 10th at 00:30 is not", () => {
    const rows = buildReportRows(
      [
        order({ id: 1, orderDate: new Date("2026-11-09T16:30:00Z") }),
        order({ id: 2, shopeeOrderId: "SP002", orderDate: new Date("2026-11-09T17:30:00Z") }),
      ],
      [product],
      [payment(50), payment(50, "SP002")],
      new Map(),
      { paidInFullBefore: "2026-11-10" }
    );

    expect(rows.map((row) => row.paymentMatch)).toEqual(["matched", "not_matched"]);
  });

  it("stay unmatched when no money was received, or when it was nothing", () => {
    const rows = buildReportRows(
      [order({ id: 1 }), order({ id: 2, shopeeOrderId: "SP002" })],
      [product],
      [payment(0, "SP002")],
      new Map(),
      { paidInFullBefore: "2026-11-10" }
    );

    expect(rows.map((row) => row.paymentMatch)).toEqual([null, "not_matched"]);
  });

  it("do nothing when the shop has no such date", () => {
    const [row] = buildReportRows([order()], [product], [payment(50)]);

    expect(row.paymentMatch).toBe("not_matched");
  });
});

describe("paidInFullBefore", () => {
  it("is set for the second shop only", () => {
    expect(paidInFullBefore("shop_2")).toBe("2026-11-10");
    expect(paidInFullBefore("shop_1")).toBeNull();
  });
});

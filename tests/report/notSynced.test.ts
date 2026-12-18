import { describe, it, expect } from "vitest";
import { buildReportRows, type ReportOrderInput, type ReportProductInput } from "@/lib/report/buildReport";

const NOT_SYNCED = "Chưa đồng bộ";

function order(overrides: Partial<ReportOrderInput> = {}): ReportOrderInput {
  return {
    id: 1,
    shopeeOrderId: "SP001",
    orderDate: new Date("2026-12-01T05:00:00Z"),
    status: "Hoàn thành",
    trackingCode: "SPXVN001",
    productName: "Piston",
    categoryName: "D100",
    lineQuantity: 1,
    orderQuantity: 3,
    sentAt: new Date("2026-12-02T03:00:00Z"),
    sendStatus: "sent",
    paidAt: null,
    cancelReceivedAt: null,
    defectRate: null,
    cancelReceiptStatus: null,
    cancelComplaintNote: null,
    note: "ghi chú của dòng thật",
    luanCheck: true,
    paidAmountOverride: null,
    ...overrides,
  };
}

const d100: ReportProductInput = { productName: "Piston", categoryName: "D100", sku: "A", kiotCode: "K_D100", collectPrice: 100 };
const d120: ReportProductInput = { productName: "Piston", categoryName: "D120", sku: "B", kiotCode: "K_D120", collectPrice: 50 };
const products = [d100, d120];
const paid = (sku: string, amount: number | null, shopeeOrderId = "SP001") => ({ shopeeOrderId, sku, amount });

// SP001 has three items at Shopee but only one line in the order list; D120 was paid for 2 of them.
describe("a line the order list is missing", () => {
  it("shows as a 'Chưa đồng bộ' row right after the order's own lines", () => {
    const rows = buildReportRows(
      [order(), order({ id: 2, shopeeOrderId: "SP002", orderQuantity: 1 })],
      products,
      [paid("A", 100), paid("B", 100), paid("A", 100, "SP002")]
    );

    expect(rows.map((row) => [row.shopeeOrderId, row.status, row.notSynced])).toEqual([
      ["SP001", "Hoàn thành", false],
      ["SP001", NOT_SYNCED, true],
      ["SP002", "Hoàn thành", false],
    ]);
  });

  it("carries the product of the SKU paid, the items still unaccounted for, and the order's own details", () => {
    const [, row] = buildReportRows([order()], products, [paid("A", 100), paid("B", 100)]);

    expect(row).toMatchObject({
      shopeeOrderId: "SP001",
      status: NOT_SYNCED,
      productName: "Piston",
      categoryName: "D120",
      sku: "B",
      kiotCode: "K_D120",
      quantity: 2,
      amountDue: 100,
      amountPaid: 100,
      paymentMatch: "matched",
      diffPercent: 0,
      trackingCode: "SPXVN001",
      orderDate: new Date("2026-12-01T05:00:00Z"),
      sendStatus: "sent",
      sentAt: new Date("2026-12-02T03:00:00Z"),
    });
  });

  it("takes nothing else from the line before it: no note, check mark or cancellation details", () => {
    const [, row] = buildReportRows([order()], products, [paid("A", 100), paid("B", 100)]);

    expect(row).toMatchObject({
      note: null,
      luanCheck: false,
      paidAmountOverride: null,
      paidAt: null,
      cancelReceivedAt: null,
      cancelReceiptStatus: null,
      defectRate: null,
      cancelComplaintNote: null,
    });
  });

  it("is judged like any line: a payment far from the price is 'không khớp'", () => {
    const [, row] = buildReportRows([order()], products, [paid("A", 100), paid("B", 60)]);

    expect(row.paymentMatch).toBe("not_matched");
    expect(row.diffPercent).toBeCloseTo(-0.4, 5);
  });

  it("does not guess a quantity when two SKUs are missing: money shown, no price comparison", () => {
    const rows = buildReportRows([order({ orderQuantity: 6 })], products, [paid("A", 100), paid("B", 100), paid("C", 70)]);

    const missing = rows.filter((row) => row.notSynced);
    expect(missing.map((row) => [row.sku, row.quantity, row.amountDue, row.amountPaid, row.paymentMatch, row.diffPercent])).toEqual([
      ["B", null, null, 100, null, null],
      ["C", null, null, 70, null, null],
    ]);
    // Each is its own row for the page: ids are unique and cannot be an order's real id.
    expect(new Set(missing.map((row) => row.orderId)).size).toBe(2);
    expect(missing.every((row) => row.orderId < 0)).toBe(true);
  });

  it("is still shown when the SKU paid is not in the product list", () => {
    const [, row] = buildReportRows([order()], products, [paid("A", 100), paid("UNKNOWN", 70)]);

    expect(row).toMatchObject({
      notSynced: true,
      productName: null,
      categoryName: null,
      sku: "UNKNOWN",
      kiotCode: null,
      quantity: 2,
      amountDue: null,
      amountPaid: 70,
      paymentMatch: null,
    });
  });

  it("follows the order's delivery outcome and return code", () => {
    const cancellations = new Map([["SP001", { types: ["returned_refunded"], returnTrackingCode: "RET1" }]]);

    const [, row] = buildReportRows([order()], products, [paid("A", 100), paid("B", 100)], cancellations);

    expect(row).toMatchObject({ deliveryResult: "returned_refunded", returnTrackingCode: "RET1" });
  });

  it("counts as paid in full for an order before the paid-in-full date, like the lines of the list", () => {
    const [, row] = buildReportRows([order()], products, [paid("A", 100), paid("B", 10)], new Map(), {
      paidInFullBefore: "2026-12-10",
    });

    expect(row.paymentMatch).toBe("matched");
  });

  it("appears once however many of the order's lines are shown, after the last of them", () => {
    const second = order({ id: 2, categoryName: "D130", orderQuantity: 4 });
    const rows = buildReportRows([order({ orderQuantity: 4 }), second, order({ id: 3, shopeeOrderId: "SP002", orderQuantity: 1 })], products, [
      paid("A", 100),
      paid("B", 100),
    ]);

    expect(rows.map((row) => [row.shopeeOrderId, row.categoryName, row.notSynced])).toEqual([
      ["SP001", "D100", false],
      ["SP001", "D130", false],
      ["SP001", "D120", true],
      ["SP002", "D100", false],
    ]);
  });

  it("is left out when asked not to add them (a filter on lines they cannot have)", () => {
    const rows = buildReportRows([order()], products, [paid("A", 100), paid("B", 100)], new Map(), { includeNotSynced: false });

    expect(rows.map((row) => row.notSynced)).toEqual([false]);
  });

  it("is not made up when the lines already add up to the items shipped", () => {
    const rows = buildReportRows([order({ orderQuantity: 1 })], products, [paid("A", 100), paid("B", 100)]);

    expect(rows.map((row) => row.notSynced)).toEqual([false]);
  });
});

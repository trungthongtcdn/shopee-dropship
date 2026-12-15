import { describe, it, expect } from "vitest";
import { buildReportRows, type ReportOrderInput, type ReportProductInput } from "@/lib/report/buildReport";
import { findUnattachedPayments } from "@/lib/report/matching";
import type { PricePoint } from "@/lib/pricing/priceHistory";

function order(overrides: Partial<ReportOrderInput> = {}): ReportOrderInput {
  return {
    id: 1,
    shopeeOrderId: "SP001",
    orderDate: null,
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

function product(overrides: Partial<ReportProductInput> = {}): ReportProductInput {
  return { productName: "Listing A", categoryName: "5 Bánh Xe", sku: "A", kiotCode: "Bo_05", collectPrice: 120, ...overrides };
}

const history = (entries: Record<string, [string, number][]>) =>
  new Map<string, PricePoint[]>(
    Object.entries(entries).map(([sku, points]) => [
      sku,
      points.map(([effectiveFrom, collectPrice]) => ({ effectiveFrom, collectPrice, sheetDate: "" })),
    ])
  );

const sibling = product({ productName: "Listing B", categoryName: "5 BÁNH XE L1", sku: "B" });

describe("price by order date", () => {
  const priceHistory = history({ A: [["2000-01-01", 100], ["2026-12-15", 120]] });

  it("owes each order the price of the Vietnamese day it was placed", () => {
    const rows = buildReportRows(
      [
        order({ id: 1, orderDate: new Date("2026-12-14T10:00:00Z"), lineQuantity: 2 }),
        order({ id: 2, shopeeOrderId: "SP002", orderDate: new Date("2026-12-14T18:00:00Z"), lineQuantity: 2 }),
      ],
      [product()],
      [],
      new Map(),
      { priceHistory }
    );

    expect(rows.map((row) => row.amountDue)).toEqual([200, 240]);
  });

  it("keeps the current price for a SKU that has no history yet", () => {
    const rows = buildReportRows([order()], [product({ collectPrice: 90 })], []);

    expect(rows[0].amountDue).toBe(90);
  });
});

describe("price by Mã Kiot", () => {
  it("takes the price of the same Kiot code when the line's own SKU has none", () => {
    const rows = buildReportRows([order()], [product({ collectPrice: null }), sibling], []);

    expect(rows[0].amountDue).toBe(120);
  });

  it("finds the Kiot code by the variation name when the listing's product has none", () => {
    const twin = product({ productName: "Listing B", sku: "B" });
    const rows = buildReportRows([order()], [product({ kiotCode: null, collectPrice: null }), twin], []);

    expect(rows[0].kiotCode).toBe("Bo_05");
    expect(rows[0].amountDue).toBe(120);
  });

  it("uses the listing's own price when one Kiot code is sold at two prices", () => {
    const rows = buildReportRows([order()], [product({ collectPrice: 80 }), sibling], []);

    expect(rows[0].amountDue).toBe(80);
  });

  it("does not guess between two prices for a SKU without its own", () => {
    const third = product({ productName: "Listing C", categoryName: "5 bánh L2", sku: "C", collectPrice: 80 });
    const rows = buildReportRows([order()], [product({ collectPrice: null }), sibling, third], []);

    expect(rows[0].amountDue).toBeNull();
  });
});

describe("payment by Mã Kiot", () => {
  const products = [product(), sibling];
  const paidOnSibling = [{ shopeeOrderId: "SP001", sku: "B", amount: 120 }];

  it("gives a line the money recorded under another SKU of its Kiot code", () => {
    const rows = buildReportRows([order()], products, paidOnSibling);

    expect(rows[0].amountPaid).toBe(120);
    expect(rows[0].paymentMatch).toBe("matched");
  });

  it("does not guess when two lines of the order share the Kiot code", () => {
    const second = order({ id: 2, categoryName: "Unknown variation", productName: "Listing C" });
    const third = product({ productName: "Listing C", categoryName: "Unknown variation", sku: "C" });
    const rows = buildReportRows([order(), second], [...products, third], paidOnSibling);

    expect(rows.map((row) => row.amountPaid)).toEqual([null, null]);
  });

  it("leaves a payment with the line that carries its SKU", () => {
    const own = order({ id: 2, productName: "Listing B", categoryName: "5 BÁNH XE L1" });
    const rows = buildReportRows([order(), own], products, paidOnSibling);

    expect(rows.map((row) => row.amountPaid)).toEqual([null, 120]);
  });

  it("counts the order's other lines even when the report does not show them", () => {
    const shown = order();
    const hidden = order({ id: 2, productName: "Listing B", categoryName: "5 BÁNH XE L1" });
    const rows = buildReportRows([shown], products, paidOnSibling, new Map(), { allLines: [shown, hidden] });

    expect(rows[0].amountPaid).toBeNull();
  });
});

describe("findUnattachedPayments", () => {
  it("lists money received for an order that no line of it takes", () => {
    const payments = [
      { shopeeOrderId: "SP001", sku: "A", amount: 120 },
      { shopeeOrderId: "SP001", sku: "ZZZ", amount: 5 },
      { shopeeOrderId: "NOT-SYNCED", sku: "A", amount: 7 },
    ];

    expect(findUnattachedPayments([order()], [product()], payments)).toEqual([
      { shopeeOrderId: "SP001", sku: "ZZZ", amount: 5 },
    ]);
  });

  it("does not list a zero amount, nor the file's second copy of a payment under product_variation", () => {
    const payments = [
      { shopeeOrderId: "SP001", sku: "A", amount: 120 },
      { shopeeOrderId: "SP001", sku: "46412114272_A", amount: 120 },
      { shopeeOrderId: "SP001", sku: "ZZZ", amount: 0 },
      { shopeeOrderId: "SP001", sku: "46412114272_B", amount: 9 },
    ];

    expect(findUnattachedPayments([order()], [product()], payments)).toEqual([
      { shopeeOrderId: "SP001", sku: "46412114272_B", amount: 9 },
    ]);
  });
});

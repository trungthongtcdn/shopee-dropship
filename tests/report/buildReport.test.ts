import { describe, it, expect } from "vitest";
import { buildReportRows, type ReportOrderInput } from "@/lib/report/buildReport";

function order(overrides: Partial<ReportOrderInput> = {}): ReportOrderInput {
  return {
    id: 1,
    shopeeOrderId: "SP001",
    orderDate: null,
    status: "Hoàn thành",
    trackingCode: "SPXVN001",
    productName: "Product 1",
    categoryName: "D100",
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

describe("buildReportRows", () => {
  it("computes amountDue from quantity x collectPrice via category-name join", () => {
    const rows = buildReportRows(
      [order({ lineQuantity: 3 })],
      [{ categoryName: "D100", sku: "SKU1", kiotCode: "Kiot1", collectPrice: 1000 }],
      []
    );
    expect(rows[0].sku).toBe("SKU1");
    expect(rows[0].kiotCode).toBe("Kiot1");
    expect(rows[0].amountDue).toBe(3000);
  });

  it("matches category name case-insensitively and trims whitespace", () => {
    const rows = buildReportRows(
      [order({ categoryName: "  d100 " })],
      [{ categoryName: "D100", sku: "SKU1", kiotCode: null, collectPrice: 500 }],
      []
    );
    expect(rows[0].amountDue).toBe(500);
  });

  it("marks payment matched when within 2% either direction", () => {
    const rows = buildReportRows(
      [order()],
      [{ categoryName: "D100", sku: "SKU1", kiotCode: null, collectPrice: 1000 }],
      [{ shopeeOrderId: "SP001", sku: "SKU1", amount: 1020 }]
    );
    expect(rows[0].amountDue).toBe(1000);
    expect(rows[0].amountPaid).toBe(1020);
    expect(rows[0].diffPercent).toBeCloseTo(0.02);
    expect(rows[0].paymentMatch).toBe("matched");
  });

  it("marks payment not_matched when paid is more than 2% under", () => {
    const rows = buildReportRows(
      [order()],
      [{ categoryName: "D100", sku: "SKU1", kiotCode: null, collectPrice: 1000 }],
      [{ shopeeOrderId: "SP001", sku: "SKU1", amount: 970 }]
    );
    expect(rows[0].paymentMatch).toBe("not_matched");
  });

  it("marks payment not_matched when paid is more than 2% over", () => {
    const rows = buildReportRows(
      [order()],
      [{ categoryName: "D100", sku: "SKU1", kiotCode: null, collectPrice: 1000 }],
      [{ shopeeOrderId: "SP001", sku: "SKU1", amount: 1050 }]
    );
    expect(rows[0].paymentMatch).toBe("not_matched");
  });

  it("leaves amountDue and paymentMatch null when no product matches the category", () => {
    const rows = buildReportRows(
      [order({ categoryName: "unknown-category" })],
      [],
      [{ shopeeOrderId: "SP001", sku: "SKU1", amount: 1000 }]
    );
    expect(rows[0].amountDue).toBeNull();
    expect(rows[0].paymentMatch).toBeNull();
  });

  it("does not cross-match payment amounts between two lines of the same multi-line order", () => {
    const rows = buildReportRows(
      [
        order({ id: 1, categoryName: "D100", lineQuantity: 1 }),
        order({ id: 2, categoryName: "D120", lineQuantity: 1 }),
      ],
      [
        { categoryName: "D100", sku: "SKU-A", kiotCode: null, collectPrice: 1000 },
        { categoryName: "D120", sku: "SKU-B", kiotCode: null, collectPrice: 2000 },
      ],
      [
        { shopeeOrderId: "SP001", sku: "SKU-A", amount: 1000 },
        { shopeeOrderId: "SP001", sku: "SKU-B", amount: 2000 },
      ]
    );

    const lineA = rows.find((row) => row.orderId === 1)!;
    const lineB = rows.find((row) => row.orderId === 2)!;
    expect(lineA.amountDue).toBe(1000);
    expect(lineA.amountPaid).toBe(1000);
    expect(lineA.paymentMatch).toBe("matched");
    expect(lineB.amountDue).toBe(2000);
    expect(lineB.amountPaid).toBe(2000);
    expect(lineB.paymentMatch).toBe("matched");
  });

  // Two listings can share a variation name ("5 Bánh Xe" / "5 BÁNH XE"); only the product name
  // tells them apart, and the payment is filed under the SKU of the listing that was sold.
  it("picks the product by its name when two listings share a variation name", () => {
    const products = [
      { productName: "Chân ghế", categoryName: "5 Bánh Xe", sku: "SKU-A", kiotCode: null, collectPrice: 1000 },
      { productName: "Combo 5 bánh", categoryName: "5 BÁNH XE", sku: "SKU-B", kiotCode: null, collectPrice: 1000 },
    ];
    const payments = [{ shopeeOrderId: "SP001", sku: "SKU-A", amount: 1000 }];
    const line = order({ productName: "Chân ghế", categoryName: "5 Bánh Xe" });

    for (const listed of [products, [...products].reverse()]) {
      const [row] = buildReportRows([line], listed, payments);
      expect(row.sku).toBe("SKU-A");
      expect(row.amountPaid).toBe(1000);
    }
  });

  it("leaves paymentMatch null when no payment has been uploaded yet", () => {
    const rows = buildReportRows(
      [order()],
      [{ categoryName: "D100", sku: "SKU1", kiotCode: null, collectPrice: 1000 }],
      []
    );
    expect(rows[0].amountDue).toBe(1000);
    expect(rows[0].amountPaid).toBeNull();
    expect(rows[0].paymentMatch).toBeNull();
  });

  it("passes through the manual/cancel-receipt operational fields unchanged", () => {
    const paidAt = new Date("2026-06-25T00:00:00Z");
    const cancelReceivedAt = new Date("2026-06-20T17:00:00Z");
    const rows = buildReportRows(
      [
        order({
          sendStatus: "sent",
          paidAt,
          cancelReceivedAt,
          defectRate: 0.05,
          cancelReceiptStatus: "received_full",
          luanCheck: true,
          note: "ghi chú",
        }),
      ],
      [],
      []
    );
    expect(rows[0].sendStatus).toBe("sent");
    expect(rows[0].paidAt).toEqual(paidAt);
    expect(rows[0].cancelReceivedAt).toEqual(cancelReceivedAt);
    expect(rows[0].defectRate).toBe(0.05);
    expect(rows[0].cancelReceiptStatus).toBe("received_full");
    expect(rows[0].luanCheck).toBe(true);
    expect(rows[0].note).toBe("ghi chú");
  });

  it("passes through orderDate unchanged", () => {
    const orderDate = new Date("2026-09-20T00:00:00Z");
    const rows = buildReportRows([order({ orderDate })], [], []);
    expect(rows[0].orderDate).toEqual(orderDate);
  });

  it("defaults deliveryResult to 'delivered' and returnTrackingCode to null when no cancellation map is given", () => {
    const rows = buildReportRows([order()], [], []);
    expect(rows[0].deliveryResult).toBe("delivered");
    expect(rows[0].returnTrackingCode).toBeNull();
  });

  it("derives deliveryResult and returnTrackingCode from the cancellation map", () => {
    const cancellationByOrderId = new Map([
      ["SP001", { types: ["returned_refunded"], returnTrackingCode: "SPXVN0000001" }],
    ]);
    const rows = buildReportRows([order()], [], [], cancellationByOrderId);
    expect(rows[0].deliveryResult).toBe("returned_refunded");
    expect(rows[0].returnTrackingCode).toBe("SPXVN0000001");
  });

  it("leaves an unrelated order's deliveryResult as 'delivered'", () => {
    const cancellationByOrderId = new Map([["SP999", { types: ["cancelled"], returnTrackingCode: null }]]);
    const rows = buildReportRows([order({ shopeeOrderId: "SP001" })], [], [], cancellationByOrderId);
    expect(rows[0].deliveryResult).toBe("delivered");
  });

  it("uses paidAmountOverride instead of the synced payment amount when set", () => {
    const rows = buildReportRows(
      [order({ paidAmountOverride: 1000 })],
      [{ categoryName: "D100", sku: "SKU1", kiotCode: null, collectPrice: 1000 }],
      [{ shopeeOrderId: "SP001", sku: "SKU1", amount: 500 }]
    );
    expect(rows[0].amountPaid).toBe(1000);
    expect(rows[0].paymentMatch).toBe("matched");
  });

  it("falls back to the synced payment amount when paidAmountOverride is null", () => {
    const rows = buildReportRows(
      [order({ paidAmountOverride: null })],
      [{ categoryName: "D100", sku: "SKU1", kiotCode: null, collectPrice: 1000 }],
      [{ shopeeOrderId: "SP001", sku: "SKU1", amount: 500 }]
    );
    expect(rows[0].amountPaid).toBe(500);
  });
});

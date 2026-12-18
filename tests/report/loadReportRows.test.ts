import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/db";
import { loadOrderStatusFilterOptions, loadReportRows } from "@/lib/report/loadReportRows";
import { parseReportFilters, STATUS_OTHER_VALUE } from "@/lib/report/filters";

async function seedOrder(
  shopeeOrderId: string,
  status: string,
  extra: { trackingCode?: string | null; sendStatus?: "sent" | "cancelled" | null; orderDate?: Date | null } = {}
) {
  return prisma.order.create({
    data: {
      shopeeOrderId,
      categoryName: `cat-${shopeeOrderId}`,
      status,
      rawRowHash: "seed",
      sheetRowIndex: 1,
      trackingCode: extra.trackingCode ?? null,
      sendStatus: extra.sendStatus ?? null,
      orderDate: extra.orderDate ?? null,
    },
  });
}

const LONG_STATUS_TEMPLATE = (day: number) =>
  `Người mua xác nhận đã nhận được hàng, tuy nhiên Người mua vẫn có thể gửi yêu cầu Trả hàng/Hoàn tiền tới ngày 2026-09-${day}.`;

describe("loadOrderStatusFilterOptions", () => {
  beforeEach(async () => {
    await prisma.order.deleteMany();
  });

  it("includes a normal short status category as its own pill", async () => {
    await seedOrder("SP001", "Hoàn thành");
    expect(await loadOrderStatusFilterOptions()).toEqual([{ value: "Hoàn thành", label: "Hoàn thành" }]);
  });

  it("groups an auto-generated long sentence status into a single 'Khác' option", async () => {
    await seedOrder("SP001", "Hoàn thành");
    await seedOrder("SP002", LONG_STATUS_TEMPLATE(10));

    expect(await loadOrderStatusFilterOptions()).toEqual([
      { value: "Hoàn thành", label: "Hoàn thành" },
      { value: STATUS_OTHER_VALUE, label: "Khác" },
    ]);
  });

  it("still collapses to a single 'Khác' option with one near-duplicate long status per day", async () => {
    await seedOrder("SP001", "Hoàn thành");
    for (let day = 1; day <= 30; day++) {
      await seedOrder(`SP-LONG-${day}`, LONG_STATUS_TEMPLATE(day));
    }

    expect(await loadOrderStatusFilterOptions()).toEqual([
      { value: "Hoàn thành", label: "Hoàn thành" },
      { value: STATUS_OTHER_VALUE, label: "Khác" },
    ]);
  });

  it("omits the 'Khác' option entirely when no status is long", async () => {
    await seedOrder("SP001", "Hoàn thành");
    await seedOrder("SP002", "Đã huỷ");
    const options = await loadOrderStatusFilterOptions();
    expect(options).toHaveLength(2);
    expect(options).toEqual(expect.arrayContaining([{ value: "Hoàn thành", label: "Hoàn thành" }, { value: "Đã huỷ", label: "Đã huỷ" }]));
  });

  afterAll(async () => {
    await prisma.order.deleteMany();
    await prisma.$disconnect();
  });
});

describe("loadReportRows", () => {
  beforeEach(async () => {
    await prisma.order.deleteMany();
    await prisma.cancellation.deleteMany();
  });

  it("hides a cancelled order with no tracking code", async () => {
    await seedOrder("SP001", "Hoàn thành");
    await seedOrder("SP002", "Đã huỷ", { trackingCode: null });

    const rows = await loadReportRows(parseReportFilters({}));
    expect(rows.map((r) => r.shopeeOrderId)).toEqual(["SP001"]);
  });

  it("keeps a cancelled order that has a tracking code", async () => {
    await seedOrder("SP001", "Đã huỷ", { trackingCode: "SPXVN00000001" });

    const rows = await loadReportRows(parseReportFilters({}));
    expect(rows.map((r) => r.shopeeOrderId)).toEqual(["SP001"]);
  });

  it("sorts by orderDate, newest first", async () => {
    await seedOrder("OLD", "Hoàn thành", { orderDate: new Date("2026-09-01") });
    await seedOrder("NEW", "Hoàn thành", { orderDate: new Date("2026-09-25") });
    await seedOrder("MID", "Hoàn thành", { orderDate: new Date("2026-09-15") });

    const rows = await loadReportRows(parseReportFilters({}));
    expect(rows.map((r) => r.shopeeOrderId)).toEqual(["NEW", "MID", "OLD"]);
  });

  it("finds an order by its return tracking code even though that field lives on Cancellation", async () => {
    await seedOrder("SP001", "Hoàn thành");
    await seedOrder("SP002", "Hoàn thành");
    await prisma.cancellation.create({
      data: {
        shopeeOrderId: "SP002",
        type: "returned_refunded",
        returnTrackingCode: "SPXVN00000099",
        rawRowHash: "seed",
        sheetRowIndex: 1,
      },
    });

    const rows = await loadReportRows(parseReportFilters({ q: "SPXVN00000099" }));
    expect(rows.map((r) => r.shopeeOrderId)).toEqual(["SP002"]);
  });

  it("filters by deliveryResult", async () => {
    await seedOrder("SP001", "Hoàn thành");
    await seedOrder("SP002", "Hoàn thành");
    await prisma.cancellation.create({
      data: { shopeeOrderId: "SP002", type: "delivery_failed", rawRowHash: "seed", sheetRowIndex: 1 },
    });

    const rows = await loadReportRows(parseReportFilters({ deliveryResult: ["delivery_failed"] }));
    expect(rows.map((r) => r.shopeeOrderId)).toEqual(["SP002"]);
  });

  afterAll(async () => {
    await prisma.order.deleteMany();
    await prisma.cancellation.deleteMany();
    await prisma.$disconnect();
  });
});

describe("loadReportRows with a line the order list is missing", () => {
  async function clear() {
    await prisma.paymentRecord.deleteMany();
    await prisma.order.deleteMany();
    await prisma.product.deleteMany();
  }

  // SP001: Shopee shipped 3 items, the order list has one line (D100 x1); D120 was paid for the rest.
  async function seedShortOrder() {
    for (const [sku, categoryName, collectPrice] of [["A", "D100", 100], ["B", "D120", 50]] as const) {
      await prisma.product.create({
        data: { sku, productName: "Piston", categoryName, collectPrice, importPrice: 1, rawRowHash: "seed", sheetRowIndex: 2 },
      });
    }
    await prisma.order.create({
      data: {
        shopeeOrderId: "SP001",
        categoryName: "D100",
        productName: "Piston",
        lineQuantity: 1,
        orderQuantity: 3,
        status: "Hoàn thành",
        trackingCode: "SPXVN001",
        rawRowHash: "seed",
        sheetRowIndex: 1,
      },
    });
    for (const [sku, amount] of [["A", 100], ["B", 100]] as const) {
      await prisma.paymentRecord.create({ data: { shopeeOrderId: "SP001", sku, amount, rawRowHash: "seed" } });
    }
  }

  beforeEach(clear);
  afterAll(async () => {
    await clear();
    await prisma.$disconnect();
  });

  it("adds a 'Chưa đồng bộ' row for the money received under a SKU the order has no line for", async () => {
    await seedShortOrder();

    const rows = await loadReportRows(parseReportFilters({}));

    expect(rows.map((r) => [r.shopeeOrderId, r.status, r.sku, r.quantity, r.amountPaid, r.notSynced])).toEqual([
      ["SP001", "Hoàn thành", "A", 1, 100, false],
      ["SP001", "Chưa đồng bộ", "B", 2, 100, true],
    ]);
  });

  it("keeps it under a payment or status filter it satisfies, and drops it under one it does not", async () => {
    await seedShortOrder();

    expect((await loadReportRows(parseReportFilters({ paymentMatch: ["matched"] }))).map((r) => r.notSynced)).toEqual([false, true]);
    expect((await loadReportRows(parseReportFilters({ status: ["Chưa đồng bộ"] }))).map((r) => r.notSynced)).toEqual([true]);
    expect(await loadReportRows(parseReportFilters({ paymentMatch: ["not_matched"] }))).toEqual([]);
  });

  it("is left out under a filter on details it does not have (received-back status, dates, send status)", async () => {
    await seedShortOrder();

    for (const raw of [{ cancelReceiptStatus: ["none"] }, { sendStatus: ["none"] }, { paidFrom: "2026-01-01" }, { luanCheck: "true" }]) {
      const rows = await loadReportRows(parseReportFilters(raw));
      expect(rows.map((r) => r.notSynced), JSON.stringify(raw)).toEqual(rows.length ? [false] : []);
    }
  });
});

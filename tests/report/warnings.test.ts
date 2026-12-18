import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/db";
import { loadPriceSyncStatus, loadUnattachedPayments } from "@/lib/report/warnings";

async function clear() {
  await prisma.syncReceipt.deleteMany();
  await prisma.paymentRecord.deleteMany();
  await prisma.order.deleteMany();
  await prisma.product.deleteMany();
}

describe("report warnings", () => {
  beforeEach(clear);
  afterAll(async () => {
    await clear();
    await prisma.$disconnect();
  });

  it("calls the price sync overdue when it has not delivered for more than 26 hours, or never", async () => {
    const receivedAt = new Date("2026-12-14T00:00:00Z");
    expect(await loadPriceSyncStatus(receivedAt)).toEqual({ receivedAt: null, overdue: true });

    await prisma.syncReceipt.create({ data: { tab: "sku_pricing", receivedAt, rowCount: 47 } });

    expect(await loadPriceSyncStatus(new Date("2026-12-15T02:00:00Z"))).toEqual({ receivedAt, overdue: false });
    expect(await loadPriceSyncStatus(new Date("2026-12-15T02:00:01Z"))).toEqual({ receivedAt, overdue: true });
  });

  it("lists payments of synced orders that no line takes", async () => {
    await prisma.product.create({
      data: { sku: "A", productName: "P", categoryName: "D100", importPrice: 1, rawRowHash: "seed", sheetRowIndex: 2 },
    });
    await prisma.order.create({
      data: { shopeeOrderId: "SP001", categoryName: "D100", productName: "P", status: "x", rawRowHash: "seed", sheetRowIndex: 1 },
    });
    for (const [shopeeOrderId, sku] of [["SP001", "A"], ["SP001", "OTHER"], ["SP999", "A"]]) {
      await prisma.paymentRecord.create({ data: { shopeeOrderId, sku, amount: 5, rawRowHash: "seed" } });
    }

    expect(await loadUnattachedPayments()).toEqual([{ shopeeOrderId: "SP001", sku: "OTHER", amount: 5 }]);
  });

  it("does not list money that a missing line of the order list explains", async () => {
    await prisma.product.create({
      data: { sku: "A", productName: "P", categoryName: "D100", importPrice: 1, rawRowHash: "seed", sheetRowIndex: 2 },
    });
    await prisma.order.create({
      data: {
        shopeeOrderId: "SP001",
        categoryName: "D100",
        productName: "P",
        lineQuantity: 1,
        orderQuantity: 3,
        status: "x",
        rawRowHash: "seed",
        sheetRowIndex: 1,
      },
    });
    for (const sku of ["A", "OTHER"]) {
      await prisma.paymentRecord.create({ data: { shopeeOrderId: "SP001", sku, amount: 5, rawRowHash: "seed" } });
    }

    expect(await loadUnattachedPayments()).toEqual([]);
  });
});

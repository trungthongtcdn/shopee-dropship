import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/db";
import { applySkuPricingPayload } from "@/lib/sync/apply";
import { vnDateText } from "@/lib/format/vnTime";
import type { IncomingRow } from "@/lib/sync/types";

function pricingRow(rowIndex: number, hash: string, sku: string, kiotCode: string, collectPrice: number): IncomingRow {
  return {
    rowIndex,
    hash,
    data: {
      "MÃ PHÂN LOẠI (SKU)": sku,
      "MÃ KIOT": kiotCode,
      "GIÁ CẦN THU VỀ": collectPrice,
    },
  };
}

describe("applySkuPricingPayload", () => {
  beforeEach(async () => {
    await prisma.syncLog.deleteMany();
    await prisma.product.deleteMany();
    await prisma.priceHistory.deleteMany();
    await prisma.syncReceipt.deleteMany();
  });

  const storedProduct = (collectPrice?: number) =>
    prisma.product.create({
      data: { sku: "SKU1", productName: "Product 1", importPrice: 58000, kiotCode: "TyHoi_D100", collectPrice, rawRowHash: "seed", sheetRowIndex: 2 },
    });
  const history = () =>
    prisma.priceHistory.findMany({
      where: { sku: "SKU1" },
      orderBy: { effectiveFrom: "asc" },
      select: { effectiveFrom: true, collectPrice: true },
    });

  it("keeps the price a SKU had, and dates the new one from the day it arrives", async () => {
    await storedProduct(56550);

    await applySkuPricingPayload([pricingRow(2, "hash-2", "SKU1", "TyHoi_D100", 60000)]);

    expect(await history()).toEqual([
      { effectiveFrom: "2000-01-01", collectPrice: 56550 },
      { effectiveFrom: vnDateText(new Date()), collectPrice: 60000 },
    ]);
  });

  it("moves a change to the date written in THỜI GIAN ÁP DỤNG", async () => {
    await storedProduct(56550);
    const row = pricingRow(2, "hash-2", "SKU1", "TyHoi_D100", 60000);
    await applySkuPricingPayload([row]);

    await applySkuPricingPayload([{ ...row, data: { ...row.data, "THỜI GIAN ÁP DỤNG": "3/11/2026" } }]);

    expect(await history()).toEqual([
      { effectiveFrom: "2000-01-01", collectPrice: 56550 },
      { effectiveFrom: "2026-11-03", collectPrice: 60000 },
    ]);
  });

  it("goes by the last row when the sheet lists a SKU twice", async () => {
    await storedProduct(56550);

    await applySkuPricingPayload([
      pricingRow(2, "hash-a", "SKU1", "TyHoi_D100", 1000),
      pricingRow(3, "hash-b", "SKU1", "TyHoi_D100", 56550),
    ]);

    expect(await history()).toEqual([{ effectiveFrom: "2000-01-01", collectPrice: 56550 }]);
  });

  it("leaves the price history alone when the price cell is blank", async () => {
    await storedProduct(56550);
    const row = pricingRow(2, "hash-2", "SKU1", "TyHoi_D100", 0);

    await applySkuPricingPayload([{ ...row, data: { ...row.data, "GIÁ CẦN THU VỀ": "" } }]);

    expect(await history()).toEqual([]);
  });

  it("remembers when the price sheet last delivered a known SKU, and not when it delivered nothing", async () => {
    await storedProduct(56550);
    await applySkuPricingPayload([]);
    await applySkuPricingPayload([pricingRow(2, "hash-1", "SKU-UNKNOWN", "X", 1)]);
    expect(await prisma.syncReceipt.findMany()).toEqual([]);

    const before = Date.now();
    await applySkuPricingPayload([pricingRow(2, "hash-1", "SKU1", "TyHoi_D100", 56550)]);

    const receipt = await prisma.syncReceipt.findUniqueOrThrow({ where: { tab: "sku_pricing" } });
    expect(receipt.rowCount).toBe(1);
    expect(receipt.receivedAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  it("patches kiotCode and collectPrice onto an existing product", async () => {
    await prisma.product.create({
      data: {
        sku: "SKU1",
        productName: "Product 1",
        importPrice: 58000,
        rawRowHash: "seed",
        sheetRowIndex: 2,
      },
    });

    const result = await applySkuPricingPayload([pricingRow(2, "hash-1", "SKU1", "TyHoi_D100", 56550)]);

    expect(result.updated).toBe(1);
    expect(result.skipped).toBe(0);
    expect(result.rowErrors).toEqual([]);

    const product = await prisma.product.findUnique({ where: { sku: "SKU1" } });
    expect(product?.kiotCode).toBe("TyHoi_D100");
    expect(product?.collectPrice).toBe(56550);
    // Untouched by this sync — proves it patches, not overwrites, the row.
    expect(product?.importPrice).toBe(58000);

    const log = await prisma.syncLog.findFirst({ where: { sourceTab: "sku_pricing" } });
    expect(log?.changeType).toBe("update");
  });

  it("skips a SKU with no matching product instead of creating one", async () => {
    const result = await applySkuPricingPayload([pricingRow(2, "hash-1", "SKU-UNKNOWN", "TyHoi_D999", 12345)]);

    expect(result.updated).toBe(0);
    expect(result.skipped).toBe(1);
    expect(result.rowErrors).toEqual([]);
    expect(await prisma.product.count()).toBe(0);
  });

  it("writes and logs nothing for a SKU whose Kiot code and price are already stored", async () => {
    await prisma.product.create({
      data: { sku: "SKU1", productName: "Product 1", importPrice: 58000, rawRowHash: "seed", sheetRowIndex: 2 },
    });
    const payload = [pricingRow(2, "hash-1", "SKU1", "TyHoi_D100", 56550)];
    await applySkuPricingPayload(payload);
    const stored = await prisma.product.findUniqueOrThrow({ where: { sku: "SKU1" } });
    expect(await prisma.syncLog.count()).toBe(1);

    const result = await applySkuPricingPayload(payload);

    expect(await prisma.syncLog.count()).toBe(1);
    expect((await prisma.product.findUniqueOrThrow({ where: { sku: "SKU1" } })).lastSyncedAt).toEqual(stored.lastSyncedAt);
    expect(result).toMatchObject({ updated: 1, unchanged: 1, skipped: 0, rowErrors: [] });
  });

  it("logs a SKU whose price changed, with the old and new value", async () => {
    await prisma.product.create({
      data: { sku: "SKU1", productName: "Product 1", importPrice: 58000, kiotCode: "TyHoi_D100", collectPrice: 56550, rawRowHash: "seed", sheetRowIndex: 2 },
    });

    const result = await applySkuPricingPayload([pricingRow(2, "hash-2", "SKU1", "TyHoi_D100", 60000)]);

    expect(result).toMatchObject({ updated: 1, unchanged: 0 });
    const log = await prisma.syncLog.findFirstOrThrow({ where: { sourceTab: "sku_pricing" } });
    expect(log.oldValue).toMatchObject({ collectPrice: 56550 });
    expect(log.newValue).toMatchObject({ collectPrice: 60000 });
  });

  afterAll(async () => {
    await prisma.priceHistory.deleteMany();
    await prisma.syncReceipt.deleteMany();
    await prisma.syncLog.deleteMany();
    await prisma.product.deleteMany();
    await prisma.$disconnect();
  });
});

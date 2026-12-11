import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/db";
import { applyProductsPayload } from "@/lib/sync/apply";
import type { IncomingRow } from "@/lib/sync/types";

function productRow(index: number, hash = `hash-${index}`): IncomingRow {
  return {
    rowIndex: index + 2,
    hash,
    data: {
      "MII - Mã phân loại": `SKU${index}`,
      "Tên sản phẩm": `Sản phẩm ${index}`,
      "Tên phân loại": `Loại ${index}`,
      "Giá nhập chưa VAT": 1000,
    },
  };
}

const sheet = (count: number) => Array.from({ length: count }, (_, index) => productRow(index));
const activeCount = () => prisma.product.count({ where: { isActive: true } });

async function clean() {
  await prisma.syncLog.deleteMany();
  await prisma.product.deleteMany();
}

describe("applyProductsPayload", () => {
  beforeEach(clean);
  afterAll(clean);

  it("brings a soft-deleted product back, keeping the Kiot code and price patched onto it", async () => {
    await applyProductsPayload([productRow(1)]);
    await prisma.product.update({
      where: { sku: "SKU1" },
      data: { isActive: false, deletedAt: new Date(), kiotCode: "Vi_Den", collectPrice: 5000 },
    });

    const result = await applyProductsPayload([productRow(1, "hash-new")]);

    expect(result.rowErrors).toEqual([]);
    expect(result.updated).toBe(1);
    expect(await prisma.product.findUnique({ where: { sku: "SKU1" } })).toMatchObject({
      isActive: true,
      deletedAt: null,
      rawRowHash: "hash-new",
      kiotCode: "Vi_Den",
      collectPrice: 5000,
    });
  });

  it("deletes nothing when the sheet sends no rows at all, and says why", async () => {
    await applyProductsPayload(sheet(3));

    const result = await applyProductsPayload([]);

    expect(result.softDeleted).toBe(0);
    expect(result.rowErrors).toEqual([{ identifier: "mass-delete", error: expect.stringContaining("3/3") }]);
    expect(await activeCount()).toBe(3);
  });

  it("deletes nothing when more than half of a real product list is missing", async () => {
    await applyProductsPayload(sheet(10));

    const result = await applyProductsPayload(sheet(4));

    expect(result.softDeleted).toBe(0);
    expect(result.rowErrors).toEqual([{ identifier: "mass-delete", error: expect.stringContaining("6/10") }]);
    expect(await activeCount()).toBe(10);
  });

  it("still deletes the few products taken off the sheet", async () => {
    await applyProductsPayload(sheet(10));

    const result = await applyProductsPayload(sheet(8));

    expect(result.softDeleted).toBe(2);
    expect(result.rowErrors).toEqual([]);
    expect(await activeCount()).toBe(8);
  });
});

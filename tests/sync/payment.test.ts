import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/db";
import { applyPaymentPayload } from "@/lib/sync/apply";
import type { IncomingRow } from "@/lib/sync/types";

function paymentRow(
  rowIndex: number,
  hash: string,
  shopeeOrderId: string,
  sku: string,
  amount: number,
  paidAtIso?: string
): IncomingRow {
  const data: Record<string, string | number> = {
    "Mã đơn hàng": shopeeOrderId,
    "Mã sản phẩm": sku,
    "Giá trị còn lại": amount,
  };
  if (paidAtIso) data["Ngày thanh toán"] = paidAtIso;
  return { rowIndex, hash, data };
}

describe("applyPaymentPayload", () => {
  beforeEach(async () => {
    await prisma.syncLog.deleteMany();
    await prisma.paymentRecord.deleteMany();
    await prisma.order.deleteMany();
    await prisma.product.deleteMany();
  });

  it("creates a payment record for a new (order id, sku) pair", async () => {
    const result = await applyPaymentPayload([paymentRow(2, "hash-1", "SP001", "SKU-A", 99590)]);

    expect(result.upserted).toBe(1);
    expect(result.skipped).toBe(0);
    expect(result.rowErrors).toEqual([]);

    const record = await prisma.paymentRecord.findUnique({ where: { shopeeOrderId_sku: { shopeeOrderId: "SP001", sku: "SKU-A" } } });
    expect(record?.amount).toBe(99590);

    const log = await prisma.syncLog.findFirst({ where: { sourceTab: "payment" } });
    expect(log?.changeType).toBe("insert");
  });

  it("keeps two SKUs of the same order as separate records instead of summing them", async () => {
    await applyPaymentPayload([
      paymentRow(2, "hash-1", "SP001", "SKU-A", 60000),
      paymentRow(3, "hash-2", "SP001", "SKU-B", 40000),
    ]);

    expect(await prisma.paymentRecord.count()).toBe(2);
    const a = await prisma.paymentRecord.findUnique({ where: { shopeeOrderId_sku: { shopeeOrderId: "SP001", sku: "SKU-A" } } });
    const b = await prisma.paymentRecord.findUnique({ where: { shopeeOrderId_sku: { shopeeOrderId: "SP001", sku: "SKU-B" } } });
    expect(a?.amount).toBe(60000);
    expect(b?.amount).toBe(40000);
  });

  it("updates an existing (order id, sku) pair's amount instead of duplicating it", async () => {
    await prisma.paymentRecord.create({
      data: { shopeeOrderId: "SP001", sku: "SKU-A", amount: 1000, rawRowHash: "seed" },
    });

    const result = await applyPaymentPayload([paymentRow(2, "hash-2", "SP001", "SKU-A", 1500)]);

    expect(result.upserted).toBe(1);
    expect(await prisma.paymentRecord.count()).toBe(1);
    const record = await prisma.paymentRecord.findUnique({ where: { shopeeOrderId_sku: { shopeeOrderId: "SP001", sku: "SKU-A" } } });
    expect(record?.amount).toBe(1500);

    const log = await prisma.syncLog.findFirst({ where: { sourceTab: "payment" }, orderBy: { id: "desc" } });
    expect(log?.changeType).toBe("update");
  });

  it("never deletes a payment record missing from the current payload", async () => {
    await prisma.paymentRecord.create({
      data: { shopeeOrderId: "SP001", sku: "SKU-A", amount: 1000, rawRowHash: "seed" },
    });

    await applyPaymentPayload([paymentRow(2, "hash-2", "SP002", "SKU-B", 500)]);

    const untouched = await prisma.paymentRecord.findUnique({ where: { shopeeOrderId_sku: { shopeeOrderId: "SP001", sku: "SKU-A" } } });
    expect(untouched?.amount).toBe(1000);
  });

  it("skips a row missing an order id, sku, or a parseable amount", async () => {
    const result = await applyPaymentPayload([
      paymentRow(2, "hash-1", "", "SKU-A", 1000),
      paymentRow(3, "hash-2", "SP003", "", 1000),
      { rowIndex: 4, hash: "hash-3", data: { "Mã đơn hàng": "SP004", "Mã sản phẩm": "SKU-A", "Giá trị còn lại": "" } },
    ]);

    expect(result.upserted).toBe(0);
    expect(result.skipped).toBe(3);
    expect(await prisma.paymentRecord.count()).toBe(0);
  });

  it("patches Order.paidAt for the matching line when 'Ngày thanh toán' is present", async () => {
    await prisma.product.create({
      data: { sku: "SKU-A", productName: "P1", categoryName: "D100", importPrice: 1000, rawRowHash: "seed", sheetRowIndex: 2 },
    });
    await prisma.order.create({
      data: { shopeeOrderId: "SP001", categoryName: "D100", status: "pending", rawRowHash: "seed", sheetRowIndex: 2 },
    });

    await applyPaymentPayload([paymentRow(2, "hash-1", "SP001", "SKU-A", 99590, "2026-09-13T00:00:00.000Z")]);

    const order = await prisma.order.findFirst({ where: { shopeeOrderId: "SP001" } });
    expect(order?.paidAt?.toISOString().slice(0, 10)).toBe("2026-09-13");
  });

  it("does not touch paidAt when 'Ngày thanh toán' is absent from the row", async () => {
    await prisma.product.create({
      data: { sku: "SKU-A", productName: "P1", categoryName: "D100", importPrice: 1000, rawRowHash: "seed", sheetRowIndex: 2 },
    });
    await prisma.order.create({
      data: { shopeeOrderId: "SP001", categoryName: "D100", status: "pending", rawRowHash: "seed", sheetRowIndex: 2 },
    });

    await applyPaymentPayload([paymentRow(2, "hash-1", "SP001", "SKU-A", 99590)]);

    const order = await prisma.order.findFirst({ where: { shopeeOrderId: "SP001" } });
    expect(order?.paidAt).toBeNull();
  });

  it("does not error when the sku has no matching product/order yet", async () => {
    const result = await applyPaymentPayload([
      paymentRow(2, "hash-1", "SP001", "SKU-UNKNOWN", 99590, "2026-09-13T00:00:00.000Z"),
    ]);
    expect(result.upserted).toBe(1);
    expect(result.rowErrors).toEqual([]);
  });

  describe("a payload sent again with nothing new (the sheet is synced every few minutes)", () => {
    const key = { shopeeOrderId_sku: { shopeeOrderId: "SP001", sku: "SKU-A" } };

    it("writes nothing and logs nothing for a row that has not changed", async () => {
      const payload = [paymentRow(2, "hash-1", "SP001", "SKU-A", 99590), paymentRow(3, "hash-2", "SP002", "SKU-B", 500)];
      await applyPaymentPayload(payload);
      const stored = await prisma.paymentRecord.findUniqueOrThrow({ where: key });
      expect(await prisma.syncLog.count()).toBe(2);

      const result = await applyPaymentPayload(payload);

      expect(await prisma.syncLog.count()).toBe(2);
      expect((await prisma.paymentRecord.findUniqueOrThrow({ where: key })).lastSyncedAt).toEqual(stored.lastSyncedAt);
      // Still reported as applied: the stored record is up to date.
      expect(result).toMatchObject({ upserted: 2, unchanged: 2, skipped: 0, rowErrors: [] });
    });

    it("logs only the row that changed, with its old and new value", async () => {
      await applyPaymentPayload([paymentRow(2, "hash-1", "SP001", "SKU-A", 99590), paymentRow(3, "hash-2", "SP002", "SKU-B", 500)]);

      const result = await applyPaymentPayload([paymentRow(2, "hash-1b", "SP001", "SKU-A", 70000), paymentRow(3, "hash-2", "SP002", "SKU-B", 500)]);

      expect(result).toMatchObject({ upserted: 2, unchanged: 1 });
      const logs = await prisma.syncLog.findMany({ where: { changeType: "update" } });
      expect(logs).toHaveLength(1);
      expect(logs[0].oldValue).toMatchObject({ amount: 99590, rawRowHash: "hash-1" });
      expect(logs[0].newValue).toMatchObject({ amount: 70000, rawRowHash: "hash-1b" });
      expect((await prisma.paymentRecord.findUniqueOrThrow({ where: key })).amount).toBe(70000);
    });

    it("still patches paidAt for an order line that arrived after its unchanged payment row", async () => {
      const payload = [paymentRow(2, "hash-1", "SP001", "SKU-A", 99590, "2026-09-13T00:00:00.000Z")];
      await applyPaymentPayload(payload);
      await prisma.product.create({
        data: { sku: "SKU-A", productName: "P1", categoryName: "D100", importPrice: 1000, rawRowHash: "seed", sheetRowIndex: 2 },
      });
      await prisma.order.create({
        data: { shopeeOrderId: "SP001", categoryName: "D100", status: "pending", rawRowHash: "seed", sheetRowIndex: 2 },
      });

      await applyPaymentPayload(payload);

      const order = await prisma.order.findFirstOrThrow({ where: { shopeeOrderId: "SP001" } });
      expect(order.paidAt?.toISOString().slice(0, 10)).toBe("2026-09-13");
    });
  });

  it("dates the line that shares the paid SKU's Kiot code when no line carries its variation name", async () => {
    const product = (sku: string, categoryName: string) =>
      prisma.product.create({
        data: { sku, productName: sku, categoryName, kiotCode: "Bo_05", importPrice: 1, rawRowHash: "seed", sheetRowIndex: 2 },
      });
    await product("SKU-A", "5 Bánh Xe");
    await product("SKU-B", "5 BÁNH XE L1");
    await prisma.order.create({
      data: { shopeeOrderId: "SP001", categoryName: "5 Bánh Xe", productName: "SKU-A", status: "x", rawRowHash: "seed", sheetRowIndex: 1 },
    });

    await applyPaymentPayload([paymentRow(2, "hash-1", "SP001", "SKU-B", 100, "2026-11-08T00:00:00.000Z")]);

    const line = await prisma.order.findFirstOrThrow({ where: { shopeeOrderId: "SP001" } });
    expect(line.paidAt?.toISOString()).toBe("2026-11-08T00:00:00.000Z");
  });

  afterAll(async () => {
    await prisma.syncLog.deleteMany();
    await prisma.paymentRecord.deleteMany();
    await prisma.order.deleteMany();
    await prisma.product.deleteMany();
    await prisma.$disconnect();
  });
});

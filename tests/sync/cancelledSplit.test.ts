import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/db";
import { applySplitCancelledPayload } from "@/lib/sync/apply";
import type { IncomingRow } from "@/lib/sync/types";

const FAILED = "Tự động hủy bởi hệ thống Shopee  lí do là: Giao hàng thất bại";
const BUYER = "Hủy bởi người mua  lí do là: Thay đổi đơn hàng";

function cancelRow(rowIndex: number, orderId: string, reason: string, hash = `h${rowIndex}`): IncomingRow {
  return {
    rowIndex,
    hash,
    data: {
      "Mã đơn hàng": orderId,
      "Trạng Thái Đơn Hàng": "Đã hủy",
      "Lý do hủy": reason,
      "Mã vận đơn": `SPX${orderId}`,
      "Ngày hủy thành công": "2026-12-01T10:00:00+07:00",
    },
  };
}

async function active(orderId: string) {
  return prisma.cancellation.findMany({ where: { shopeeOrderId: orderId, isActive: true } });
}

// Shop 2's sheet 5.1 lists delivery failures and ordinary cancellations together; the
// server sorts them by the cancel reason into the page's "Giao thất bại" and "Đã huỷ" types.
describe("applySplitCancelledPayload", () => {
  beforeEach(async () => {
    await prisma.syncLog.deleteMany();
    await prisma.cancellation.deleteMany();
  });

  afterAll(async () => {
    await prisma.syncLog.deleteMany();
    await prisma.cancellation.deleteMany();
  });

  it("files a delivery failure as delivery_failed and every other order as cancelled", async () => {
    const result = await applySplitCancelledPayload([cancelRow(3, "SP-FAIL", FAILED), cancelRow(4, "SP-BUYER", BUYER)]);

    expect(result.inserted).toBe(2);
    expect(result.rowErrors).toEqual([]);
    expect((await active("SP-FAIL")).map((r) => r.type)).toEqual(["delivery_failed"]);
    expect((await active("SP-BUYER")).map((r) => r.type)).toEqual(["cancelled"]);
  });

  it("keeps the cancelled date as the time of the delivery failure", async () => {
    await applySplitCancelledPayload([cancelRow(3, "SP-FAIL", FAILED)]);

    const [stored] = await active("SP-FAIL");
    expect(stored.cancelledAt?.toISOString()).toBe("2026-12-01T03:00:00.000Z");
  });

  it("moves an order already stored as cancelled to delivery_failed without losing what staff typed", async () => {
    const warnedAt = new Date("2026-12-02T00:00:00Z");
    const before = await prisma.cancellation.create({
      data: {
        shopeeOrderId: "SP-FAIL",
        type: "cancelled",
        rawRowHash: "old",
        sheetRowIndex: 3,
        supplierNoteEdit: "NCC đã nhận",
        overdueWarnedAt: warnedAt,
      },
    });

    const result = await applySplitCancelledPayload([cancelRow(3, "SP-FAIL", FAILED)]);

    const stored = await active("SP-FAIL");
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      id: before.id,
      type: "delivery_failed",
      supplierNoteEdit: "NCC đã nhận",
      overdueWarnedAt: warnedAt,
    });
    expect(result.softDeleted).toBe(0);
    expect(result.rowErrors).toEqual([]);
  });

  it("does not stumble over a delivery_failed row the order already has", async () => {
    await prisma.cancellation.create({ data: { shopeeOrderId: "SP-FAIL", type: "cancelled", rawRowHash: "old", sheetRowIndex: 3 } });
    await prisma.cancellation.create({ data: { shopeeOrderId: "SP-FAIL", type: "delivery_failed", rawRowHash: "old", sheetRowIndex: 3 } });

    const result = await applySplitCancelledPayload([cancelRow(3, "SP-FAIL", FAILED)]);

    expect(result.rowErrors).toEqual([]);
    expect((await active("SP-FAIL")).map((r) => r.type)).toEqual(["delivery_failed"]);
  });

  it("soft-deletes an order that left the sheet, in whichever type it was", async () => {
    await applySplitCancelledPayload([cancelRow(3, "SP-FAIL", FAILED), cancelRow(4, "SP-BUYER", BUYER)]);

    const result = await applySplitCancelledPayload([]);

    expect(result.softDeleted).toBe(2);
    expect(await active("SP-FAIL")).toHaveLength(0);
    expect(await active("SP-BUYER")).toHaveLength(0);
  });

  it("treats an order as a delivery failure when any of its lines says so", async () => {
    await applySplitCancelledPayload([cancelRow(3, "SP-MIX", BUYER), cancelRow(4, "SP-MIX", FAILED)]);

    expect((await active("SP-MIX")).map((r) => r.type)).toEqual(["delivery_failed"]);
  });

  it("switches a soft-deleted row on again when the order is listed once more", async () => {
    await applySplitCancelledPayload([cancelRow(3, "SP-FAIL", FAILED), cancelRow(4, "SP-BUYER", BUYER)]);
    await applySplitCancelledPayload([]);

    const result = await applySplitCancelledPayload([cancelRow(3, "SP-FAIL", FAILED, "v2"), cancelRow(4, "SP-BUYER", BUYER, "v2")]);

    expect(result.rowErrors).toEqual([]);
    expect(result.inserted).toBe(0);
    expect(result.updated).toBe(2);
    expect((await active("SP-FAIL")).map((r) => r.type)).toEqual(["delivery_failed"]);
    expect((await active("SP-BUYER")).map((r) => r.type)).toEqual(["cancelled"]);
  });

  it("updates a stored row in place when its sheet row changes", async () => {
    await applySplitCancelledPayload([cancelRow(3, "SP-FAIL", FAILED, "v1")]);
    const result = await applySplitCancelledPayload([cancelRow(3, "SP-FAIL", FAILED, "v2")]);

    expect(result.updated).toBe(1);
    expect(result.inserted).toBe(0);
  });
});

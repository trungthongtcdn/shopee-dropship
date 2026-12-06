import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { prisma } from "@/lib/db";

const fetchMessages = vi.fn();
vi.mock("@/lib/zalo/bridge", () => ({ fetchMessages: (...args: unknown[]) => fetchMessages(...args) }));

import { CANCEL_RECEIPT_CONFIRM_PURPOSE, findKnownTrackingCodes, runCancelReceiptPollCycle } from "@/lib/zalo/cancelReceiptPoller";

const message = (id: string, content: string) => ({ msg_id: id, from_uid: "u", from_name: "Luân", is_self: false, content, ts: String(Date.now()) });

async function clear() {
  await prisma.zaloCancelReceiptLog.deleteMany();
  await prisma.zaloWatchConfig.deleteMany();
  await prisma.order.deleteMany();
  await prisma.cancellation.deleteMany();
}

const order = (shopeeOrderId: string, trackingCode: string, isActive = true) =>
  prisma.order.create({ data: { shopeeOrderId, categoryName: "A", status: "x", trackingCode, isActive, rawRowHash: shopeeOrderId, sheetRowIndex: 1 } });

describe("cancel receipts for any carrier", () => {
  beforeEach(async () => {
    await clear();
    fetchMessages.mockReset();
  });

  it("knows a code held as an order's tracking code or as any of a return's codes, and no inactive one", async () => {
    await order("O1", "EA340032044VN");
    await order("O2", "GRQINACTIVE1", false);
    await prisma.cancellation.create({
      data: { shopeeOrderId: "O3", type: "returned_refunded", returnTrackingCode: "GRQ7H984", returnTrackingCodes: ["GRQ7H984", "GRQF9D8A"], rawRowHash: "h", sheetRowIndex: 1 },
    });

    const known = await findKnownTrackingCodes(["EA340032044VN", "GRQINACTIVE1", "GRQF9D8A", "NOTHELD123"]);

    expect([...known].sort()).toEqual(["EA340032044VN", "GRQF9D8A"]);
  });

  it("records the receipt of a group message that names only such a code", async () => {
    await order("O1", "EA340032044VN");
    await prisma.zaloWatchConfig.create({ data: { purpose: CANCEL_RECEIPT_CONFIRM_PURPOSE, threadId: "G2", threadType: "group", threadName: "Huỷ" } });
    fetchMessages.mockResolvedValue([message("1", "ea340032044vn đã nhận"), message("2", "chiều nay giao 20260101 nhé")]);

    const result = await runCancelReceiptPollCycle();

    expect(result).toEqual({ processed: 2, matched: 1 });
    expect((await prisma.order.findFirstOrThrow({ where: { shopeeOrderId: "O1" } })).cancelReceiptStatus).toBe("received_full");
    const logs = await prisma.zaloCancelReceiptLog.findMany();
    expect(logs.map((log) => log.codes)).toEqual([["EA340032044VN"]]);
  });

  afterAll(async () => {
    await clear();
    await prisma.$disconnect();
  });
});

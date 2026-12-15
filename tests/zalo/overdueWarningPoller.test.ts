import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";

const sendGroupMessage = vi.fn(async (..._args: unknown[]) => undefined);

vi.mock("@/lib/zalo/bridge", () => ({
  sendGroupMessage: (...args: unknown[]) => sendGroupMessage(...args),
}));

import { prisma } from "@/lib/db";
import { OVERDUE_WARNING_PURPOSE, runOverdueWarningPollCycle } from "@/lib/zalo/overdueWarningPoller";

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);

async function seedUnresolvedOrder(shopeeOrderId: string) {
  await prisma.order.create({
    data: { shopeeOrderId, categoryName: "D100", status: "Hoàn thành", rawRowHash: "seed", sheetRowIndex: 1 },
  });
}

describe("runOverdueWarningPollCycle", () => {
  beforeEach(async () => {
    sendGroupMessage.mockClear();
    await prisma.cancellation.deleteMany();
    await prisma.order.deleteMany();
    await prisma.zaloWatchConfig.deleteMany({ where: { purpose: OVERDUE_WARNING_PURPOSE } });
    await prisma.zaloWatchConfig.create({
      data: { purpose: OVERDUE_WARNING_PURPOSE, threadId: "g1", threadType: "group", threadName: "Cảnh báo" },
    });
  });

  afterAll(async () => {
    await prisma.cancellation.deleteMany();
    await prisma.order.deleteMany();
    await prisma.zaloWatchConfig.deleteMany({ where: { purpose: OVERDUE_WARNING_PURPOSE } });
    await prisma.$disconnect();
  });

  it("names each overdue order with its type, a cancelled one as Đã huỷ, and warns once", async () => {
    await seedUnresolvedOrder("SPZ001");
    await prisma.cancellation.create({
      data: { shopeeOrderId: "SPZ001", type: "cancelled", trackingCode: "SPX1", cancelledAt: hoursAgo(49), rawRowHash: "s", sheetRowIndex: 1 },
    });
    await seedUnresolvedOrder("SPZ002");
    await prisma.cancellation.create({
      data: { shopeeOrderId: "SPZ002", type: "delivery_failed", cancelledAt: hoursAgo(49), rawRowHash: "s", sheetRowIndex: 1 },
    });

    const first = await runOverdueWarningPollCycle();
    const again = await runOverdueWarningPollCycle();

    expect(first).toEqual({ newlyWarned: 2 });
    expect(again).toEqual({ newlyWarned: 0 });
    expect(sendGroupMessage).toHaveBeenCalledTimes(1);
    const message = String(sendGroupMessage.mock.calls[0][1]);
    expect(message).toContain("SPZ001 (Đã huỷ, 2 ngày)");
    expect(message).toContain("SPZ002 (Giao thất bại, 2 ngày)");
  });
});

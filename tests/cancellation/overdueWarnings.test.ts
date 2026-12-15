import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/db";
import { loadOverdueWarnings } from "@/lib/cancellation/overdueWarnings";

function hoursAgo(hours: number): Date {
  return new Date(Date.now() - hours * 60 * 60 * 1000);
}

async function seedOrder(shopeeOrderId: string, extra: Record<string, unknown> = {}) {
  return prisma.order.create({
    data: {
      shopeeOrderId,
      categoryName: "D100",
      status: "Hoàn thành",
      rawRowHash: "seed",
      sheetRowIndex: 1,
      ...extra,
    },
  });
}

async function seedCancellation(
  shopeeOrderId: string,
  type: "cancelled" | "delivery_failed" | "returned_refunded",
  extra: Record<string, unknown> = {}
) {
  return prisma.cancellation.create({
    data: { shopeeOrderId, type, rawRowHash: "seed", sheetRowIndex: 1, ...extra },
  });
}

describe("loadOverdueWarnings", () => {
  beforeEach(async () => {
    await prisma.cancellation.deleteMany();
    await prisma.order.deleteMany();
  });

  it("flags a THHT (returned_refunded) row overdue past 5 days with no status filled in", async () => {
    await seedOrder("SPOV001");
    await seedCancellation("SPOV001", "returned_refunded", { complaintAt: hoursAgo(5 * 24 + 1) });

    const warnings = await loadOverdueWarnings();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ shopeeOrderId: "SPOV001", type: "returned_refunded", alreadyWarned: false });
    expect(warnings[0].daysOverdue).toBeGreaterThanOrEqual(5);
  });

  it("does not flag a THHT row still under 5 days", async () => {
    await seedOrder("SPOV002");
    await seedCancellation("SPOV002", "returned_refunded", { complaintAt: hoursAgo(5 * 24 - 1) });

    expect(await loadOverdueWarnings()).toHaveLength(0);
  });

  it("flags a delivery_failed row overdue past 1 day with no status filled in", async () => {
    await seedOrder("SPOV003");
    await seedCancellation("SPOV003", "delivery_failed", { cancelledAt: hoursAgo(24 + 1) });

    const warnings = await loadOverdueWarnings();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ shopeeOrderId: "SPOV003", type: "delivery_failed" });
  });

  it("does not flag a delivery_failed row still under 1 day", async () => {
    await seedOrder("SPOV004");
    await seedCancellation("SPOV004", "delivery_failed", { cancelledAt: hoursAgo(1) });

    expect(await loadOverdueWarnings()).toHaveLength(0);
  });

  it("stops flagging once cancelReceiptStatus is filled in", async () => {
    await seedOrder("SPOV005", { cancelReceiptStatus: "received_full" });
    await seedCancellation("SPOV005", "returned_refunded", { complaintAt: hoursAgo(5 * 24 + 1) });

    expect(await loadOverdueWarnings()).toHaveLength(0);
  });

  it("keeps flagging an overdue row whose cancelComplaintNote is filled in but receipt status is still empty", async () => {
    await seedOrder("SPOV006", { cancelComplaintNote: "đang kn" });
    await seedCancellation("SPOV006", "returned_refunded", { complaintAt: hoursAgo(5 * 24 + 1) });

    const warnings = await loadOverdueWarnings();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ shopeeOrderId: "SPOV006", type: "returned_refunded" });
  });

  it("ignores rows with no trigger timestamp at all", async () => {
    await seedOrder("SPOV007");
    await seedCancellation("SPOV007", "returned_refunded", { complaintAt: null });

    expect(await loadOverdueWarnings()).toHaveLength(0);
  });

  it("reports alreadyWarned true when overdueWarnedAt is set, but still includes the row", async () => {
    await seedOrder("SPOV008");
    await seedCancellation("SPOV008", "returned_refunded", {
      complaintAt: hoursAgo(5 * 24 + 1),
      overdueWarnedAt: hoursAgo(1),
    });

    const warnings = await loadOverdueWarnings();
    expect(warnings).toHaveLength(1);
    expect(warnings[0].alreadyWarned).toBe(true);
  });

  it("does not flag a return the buyer is still sending back, however old the complaint", async () => {
    await seedOrder("SPOV009");
    await seedCancellation("SPOV009", "returned_refunded", {
      complaintAt: hoursAgo(30 * 24),
      returnRefundStatus: "Người mua đang trả hàng",
    });
    await seedOrder("SPOV010");
    await seedCancellation("SPOV010", "returned_refunded", {
      complaintAt: hoursAgo(30 * 24),
      returnRefundStatus: " người mua đang trả hàng ",
    });

    expect(await loadOverdueWarnings()).toHaveLength(0);
  });

  it("flags it again, still counted from the complaint, once the status moves on", async () => {
    await seedOrder("SPOV011");
    await seedCancellation("SPOV011", "returned_refunded", {
      complaintAt: hoursAgo(30 * 24 + 1),
      returnRefundStatus: "Đã hoàn tiền cho Người mua",
    });

    const warnings = await loadOverdueWarnings();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ shopeeOrderId: "SPOV011", daysOverdue: 30 });
  });

  // "đơn đã huỷ & giao thất bại: sau 1 ngày kể từ ngày huỷ thành công" (Luân's table).
  describe("cancelled orders", () => {
    it("flags a cancelled row past 1 day with no status filled in", async () => {
      await seedOrder("SPOV020");
      await seedCancellation("SPOV020", "cancelled", { cancelledAt: hoursAgo(24 + 1), trackingCode: "SPX20" });

      const warnings = await loadOverdueWarnings();
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatchObject({ shopeeOrderId: "SPOV020", type: "cancelled", alreadyWarned: false });
    });

    it("does not flag a cancelled row still under 1 day", async () => {
      await seedOrder("SPOV021");
      await seedCancellation("SPOV021", "cancelled", { cancelledAt: hoursAgo(1), trackingCode: "SPX21" });

      expect(await loadOverdueWarnings()).toHaveLength(0);
    });

    it("stops flagging once the receipt status is filled in", async () => {
      await seedOrder("SPOV022", { cancelReceiptStatus: "not_received" });
      await seedCancellation("SPOV022", "cancelled", { cancelledAt: hoursAgo(5 * 24), trackingCode: "SPX22" });

      expect(await loadOverdueWarnings()).toHaveLength(0);
    });

    it("skips a cancelled order with no tracking code for shop 1, which only lists shipped ones", async () => {
      await seedOrder("SPOV023");
      await seedCancellation("SPOV023", "cancelled", { cancelledAt: hoursAgo(5 * 24) });

      expect(await loadOverdueWarnings("shop_1")).toHaveLength(0);
    });

    it("flags a cancelled order with no tracking code for a shop without that rule", async () => {
      await seedOrder("SPOV024");
      await seedCancellation("SPOV024", "cancelled", { cancelledAt: hoursAgo(5 * 24) });

      const warnings = await loadOverdueWarnings("shop_2");
      expect(warnings.map((w) => w.shopeeOrderId)).toEqual(["SPOV024"]);
    });

    it("warns once for an order that is both cancelled and a delivery failure", async () => {
      await seedOrder("SPOV025");
      await seedCancellation("SPOV025", "cancelled", { cancelledAt: hoursAgo(5 * 24), trackingCode: "SPX25" });
      await seedCancellation("SPOV025", "delivery_failed", { cancelledAt: hoursAgo(5 * 24), trackingCode: "SPX25" });

      const warnings = await loadOverdueWarnings();
      expect(warnings.map((w) => w.type)).toEqual(["delivery_failed"]);
    });
  });

  afterAll(async () => {
    await prisma.cancellation.deleteMany();
    await prisma.order.deleteMany();
    await prisma.$disconnect();
  });
});

import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/db";
import { loadCancellationRows, parseCancellationFilters } from "@/lib/cancellation/loadCancellationRows";

async function seedCancellation(
  shopeeOrderId: string,
  type: "cancelled" | "delivery_failed" | "returned_refunded",
  extra: { trackingCode?: string; returnTrackingCode?: string } = {}
) {
  return prisma.cancellation.create({
    data: { shopeeOrderId, type, rawRowHash: "seed", sheetRowIndex: 1, ...extra },
  });
}

describe("parseCancellationFilters", () => {
  it("defaults to no type filter and empty search when absent", () => {
    expect(parseCancellationFilters({})).toEqual({ types: [], q: "" });
  });

  it("wraps a single repeated value into a one-element array", () => {
    expect(parseCancellationFilters({ type: "cancelled" })).toEqual({ types: ["cancelled"], q: "" });
  });

  it("keeps multiple repeated values as an array", () => {
    expect(parseCancellationFilters({ type: ["cancelled", "delivery_failed"] })).toEqual({
      types: ["cancelled", "delivery_failed"],
      q: "",
    });
  });

  it("trims whitespace from the search query", () => {
    expect(parseCancellationFilters({ q: "  SP001  " })).toEqual({ types: [], q: "SP001" });
  });
});

describe("loadCancellationRows", () => {
  beforeEach(async () => {
    await prisma.cancellation.deleteMany();
  });

  // Luân's table for this page lists three types: THHT, Giao thất bại and Đã huỷ.
  it("shows 'cancelled' rows next to the other types when no type filter is set", async () => {
    await seedCancellation("SP001", "cancelled");
    await seedCancellation("SP002", "delivery_failed");
    await seedCancellation("SP003", "returned_refunded");

    const rows = await loadCancellationRows({ types: [], q: "" });
    expect(rows.map((r) => r.shopeeOrderId).sort()).toEqual(["SP001", "SP002", "SP003"]);
  });

  it("filters down to 'cancelled' alone when asked for it", async () => {
    await seedCancellation("SP001", "cancelled");
    await seedCancellation("SP003", "returned_refunded");

    const rows = await loadCancellationRows({ types: ["cancelled"], q: "" });
    expect(rows.map((r) => r.shopeeOrderId)).toEqual(["SP001"]);
  });

  it("still applies the search to cancelled rows", async () => {
    await seedCancellation("SP001", "cancelled", { trackingCode: "GYMQTBH7" });
    await seedCancellation("SP004", "cancelled", { trackingCode: "OTHER" });

    const rows = await loadCancellationRows({ types: [], q: "gymq" });
    expect(rows.map((r) => r.shopeeOrderId)).toEqual(["SP001"]);
  });

  // Shop 1's sheet 4.1 lists every cancelled order; only those with a tracking code
  // (a parcel that was handed over) are wanted on the page.
  describe("cancelledNeedsTrackingCode (shop 1)", () => {
    it("drops cancelled rows without a tracking code and keeps the other types as they are", async () => {
      await seedCancellation("SP001", "cancelled", { trackingCode: "SPX1" });
      await seedCancellation("SP002", "cancelled");
      await seedCancellation("SP003", "cancelled", { trackingCode: "" });
      await seedCancellation("SP004", "delivery_failed");
      await seedCancellation("SP005", "returned_refunded");

      const rows = await loadCancellationRows({ types: [], q: "", cancelledNeedsTrackingCode: true });
      expect(rows.map((r) => r.shopeeOrderId).sort()).toEqual(["SP001", "SP004", "SP005"]);
    });

    it("keeps them all when the shop has no such rule", async () => {
      await seedCancellation("SP002", "cancelled");

      const rows = await loadCancellationRows({ types: [], q: "", cancelledNeedsTrackingCode: false });
      expect(rows.map((r) => r.shopeeOrderId)).toEqual(["SP002"]);
    });

    it("keeps the search working next to the rule", async () => {
      await seedCancellation("SP001", "cancelled", { trackingCode: "SPX1" });
      await seedCancellation("SP002", "cancelled");

      const rows = await loadCancellationRows({ types: [], q: "SP00", cancelledNeedsTrackingCode: true });
      expect(rows.map((r) => r.shopeeOrderId)).toEqual(["SP001"]);
    });
  });

  // 4.1 also lists the orders Shopee cancelled after a failed delivery, and 4.2 lists the same
  // orders: one order must not show up under both "Đã huỷ" and "Giao thất bại".
  it("hides a cancelled row when the same order is already listed as a delivery failure", async () => {
    await seedCancellation("SP001", "cancelled", { trackingCode: "SPX1" });
    await seedCancellation("SP001", "delivery_failed", { trackingCode: "SPX1" });
    await seedCancellation("SP002", "cancelled", { trackingCode: "SPX2" });

    const rows = await loadCancellationRows({ types: [], q: "" });
    expect(rows.map((r) => `${r.shopeeOrderId}:${r.type}`).sort()).toEqual(["SP001:delivery_failed", "SP002:cancelled"]);
  });

  it("brings the cancelled row back once the delivery failure row is gone", async () => {
    await seedCancellation("SP001", "cancelled", { trackingCode: "SPX1" });
    const failed = await seedCancellation("SP001", "delivery_failed", { trackingCode: "SPX1" });
    await prisma.cancellation.update({ where: { id: failed.id }, data: { isActive: false } });

    const rows = await loadCancellationRows({ types: [], q: "" });
    expect(rows.map((r) => r.type)).toEqual(["cancelled"]);
  });

  it("filters down to the selected types only", async () => {
    await seedCancellation("SP001", "cancelled");
    await seedCancellation("SP002", "delivery_failed");
    await seedCancellation("SP003", "returned_refunded");

    const rows = await loadCancellationRows({ types: ["returned_refunded"], q: "" });
    expect(rows.map((r) => r.shopeeOrderId).sort()).toEqual(["SP003"]);
  });

  it("excludes soft-deleted rows", async () => {
    const row = await seedCancellation("SP002", "delivery_failed");
    await prisma.cancellation.update({ where: { id: row.id }, data: { isActive: false } });

    const rows = await loadCancellationRows({ types: [], q: "" });
    expect(rows).toHaveLength(0);
  });

  it("searches by shopeeOrderId", async () => {
    await seedCancellation("SP001", "delivery_failed");
    await seedCancellation("SP002", "delivery_failed");

    const rows = await loadCancellationRows({ types: [], q: "SP001" });
    expect(rows.map((r) => r.shopeeOrderId)).toEqual(["SP001"]);
  });

  it("searches by the outbound trackingCode", async () => {
    await seedCancellation("SP001", "delivery_failed", { trackingCode: "SPXVN00000001" });
    await seedCancellation("SP002", "delivery_failed", { trackingCode: "SPXVN00000002" });

    const rows = await loadCancellationRows({ types: [], q: "SPXVN00000001" });
    expect(rows.map((r) => r.shopeeOrderId)).toEqual(["SP001"]);
  });

  it("searches by returnTrackingCode", async () => {
    await seedCancellation("SP001", "returned_refunded", { returnTrackingCode: "SPXVN99999991" });
    await seedCancellation("SP002", "returned_refunded", { returnTrackingCode: "SPXVN99999992" });

    const rows = await loadCancellationRows({ types: [], q: "SPXVN99999991" });
    expect(rows.map((r) => r.shopeeOrderId)).toEqual(["SP001"]);
  });

  afterAll(async () => {
    await prisma.cancellation.deleteMany();
    await prisma.$disconnect();
  });
});

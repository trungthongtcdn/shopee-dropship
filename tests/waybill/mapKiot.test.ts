import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { prisma } from "@/lib/db";
import type { WaybillPage } from "@/lib/waybill/items";

// The price sheet ("GIÁ FULL") as a stub: Ghe_Den is kept at kho56, and its Shopee SKU is "GHE_DEN_SELLER".
vi.mock("@/lib/kiot", async () => {
  const { applyKiotMap, KiotMap } = await import("@/lib/waybill/kiotMap");
  const map = new KiotMap([{ sku: "GHE_DEN_SELLER", kiotCode: "Ghe_Den", store: "kho56", cost: null }]);
  return {
    kiotCatalog: () => ({
      mapPages: async (pages: WaybillPage[]) => {
        const applied = applyKiotMap(pages, map);
        return { pages: applied.pages, notices: [], khoOptions: map.khoOptions() };
      },
    }),
  };
});

import { mapKiot } from "@/lib/waybill/deliver";

const page = (items: { name: string; variant: string; quantity?: number; sku?: string }[]): WaybillPage => ({
  pageIndex: 0,
  shopeeOrderId: "ORDER1",
  trackingCode: null,
  declaredTotalQuantity: items.length,
  items: items.map((item) => ({ quantity: 1, ...item })),
});

describe("mapKiot, for labels that carry no SKU", () => {
  beforeEach(async () => {
    await prisma.product.deleteMany();
    // The product list's SKU is the Shopee variation id, not the seller SKU of the price sheet.
    await prisma.product.create({
      data: { sku: "346050644272", productName: "Ghế xoay", categoryName: "Đen", kiotCode: "Ghe_Den*2", importPrice: 1, rawRowHash: "h", sheetRowIndex: 1 },
    });
  });

  it("finds the Mã Kiot in the product list by the variation name, and the price sheet gives its store", async () => {
    const result = await mapKiot([page([{ name: "Ghế xoay", variant: "Đen", quantity: 3 }])]);

    expect(result.pages[0].items[0].kiotLines).toEqual([{ sku: "Ghe_Den", quantity: 6, kiotCode: "Ghe_Den", kiotStore: "kho56" }]);
  });

  it("still finds it when the sync has dropped the product from the list", async () => {
    await prisma.product.updateMany({ data: { isActive: false } });

    const result = await mapKiot([page([{ name: "Ghế xoay", variant: "Đen" }])]);

    expect(result.pages[0].items[0].kiotLines?.[0].kiotCode).toBe("Ghe_Den");
  });

  it("leaves a product the list does not have as it was, and says so", async () => {
    const result = await mapKiot([page([{ name: "Lạ", variant: "Xanh" }])]);

    expect(result.pages[0].items[0].kiotLines).toBeUndefined();
    expect(result.notices.join("\n")).toContain("Lạ [Xanh]");
  });

  it("uses the SKU the label does carry, through the price sheet, without asking the product list", async () => {
    const result = await mapKiot([page([{ name: "Ghế xoay", variant: "Trắng", sku: "GHE_DEN_SELLER" }])]);

    expect(result.pages[0].items[0].kiotLines?.[0].kiotCode).toBe("Ghe_Den");
    expect(result.notices).toEqual([]);
  });

  afterAll(async () => {
    await prisma.product.deleteMany();
    await prisma.$disconnect();
  });
});

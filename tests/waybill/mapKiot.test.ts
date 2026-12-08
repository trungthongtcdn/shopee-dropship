import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { prisma } from "@/lib/db";
import type { WaybillPage } from "@/lib/waybill/items";

// The price sheet ("GIÁ FULL") as a stub: one SKU, GHE_DEN, held in Kiot as Ghe_Den at kho56.
vi.mock("@/lib/kiot", async () => {
  const { applyKiotMap, KiotMap } = await import("@/lib/waybill/kiotMap");
  const map = new KiotMap([{ sku: "GHE_DEN", kiotCode: "Ghe_Den", store: "kho56", cost: null }]);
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

const page = (items: { name: string; variant: string; sku?: string }[]): WaybillPage => ({
  pageIndex: 0,
  shopeeOrderId: "ORDER1",
  trackingCode: null,
  declaredTotalQuantity: items.length,
  items: items.map((item) => ({ quantity: 1, ...item })),
});

describe("mapKiot, for labels that carry no SKU", () => {
  beforeEach(async () => {
    await prisma.product.deleteMany();
    await prisma.product.create({ data: { sku: "GHE_DEN", productName: "Ghế xoay", categoryName: "Đen", importPrice: 1, rawRowHash: "h", sheetRowIndex: 1 } });
  });

  it("finds the SKU from the product list by the variation name, and the price sheet gives the Kiot code and store", async () => {
    const result = await mapKiot([page([{ name: "Ghế xoay", variant: "Đen" }])]);

    expect(result.pages[0].items[0]).toMatchObject({ sku: "GHE_DEN", kiotLines: [{ kiotCode: "Ghe_Den", kiotStore: "kho56", quantity: 1 }] });
  });

  it("leaves a product the list does not have as it was, and says so", async () => {
    const result = await mapKiot([page([{ name: "Lạ", variant: "Xanh" }])]);

    expect(result.pages[0].items[0].kiotLines).toBeUndefined();
    expect(result.notices.join("\n")).toContain("Lạ [Xanh]");
  });

  it("uses the SKU the label does carry without asking the product list", async () => {
    const result = await mapKiot([page([{ name: "Ghế xoay", variant: "Trắng", sku: "GHE_DEN" }])]);

    expect(result.pages[0].items[0].kiotLines?.[0].kiotCode).toBe("Ghe_Den");
    expect(result.notices).toEqual([]);
  });

  afterAll(async () => {
    await prisma.product.deleteMany();
    await prisma.$disconnect();
  });
});

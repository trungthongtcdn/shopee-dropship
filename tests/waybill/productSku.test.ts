import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/db";
import { fillSkus, fillSkusFromProducts, type ProductRef } from "@/lib/waybill/productSku";
import type { WaybillPage } from "@/lib/waybill/items";

const page = (items: { name: string; variant: string; quantity?: number; sku?: string }[], pageIndex = 0): WaybillPage => ({
  pageIndex,
  shopeeOrderId: `ORDER${pageIndex}`,
  trackingCode: null,
  declaredTotalQuantity: items.length,
  items: items.map((item) => ({ quantity: 1, ...item })),
});

const product = (sku: string, categoryName: string | null, productName = "Sản phẩm"): ProductRef => ({ sku, categoryName, productName });

describe("fillSkus: the SKU the label doesn't carry, from the product list", () => {
  it("gives an item the SKU of the product whose category (variation) name is the item's, whatever the spacing and case", () => {
    const result = fillSkus([page([{ name: "Ghế", variant: "5  BÁNH   XE" }])], [product("GHE5", "5 bánh xe")]);

    expect(result.pages[0].items[0].sku).toBe("GHE5");
    expect(result.unmatched).toEqual([]);
  });

  it("reads past a space the label's line wrap put inside a word", () => {
    const result = fillSkus([page([{ name: "Xà đơn", variant: "Xà 80-130cm(Mú t Dài)" }])], [product("XA80", "Xà 80-130cm (Mút Dài)")]);

    expect(result.pages[0].items[0].sku).toBe("XA80");
  });

  it("leaves an item that already has a SKU alone", () => {
    const result = fillSkus([page([{ name: "Ghế", variant: "Đen", sku: "OWN" }])], [product("OTHER", "Đen")]);

    expect(result.pages[0].items[0].sku).toBe("OWN");
  });

  it("does not change the pages it was given", () => {
    const pages = [page([{ name: "Ghế", variant: "Đen" }])];

    fillSkus(pages, [product("GHE", "Đen")]);

    expect(pages[0].items[0].sku).toBeUndefined();
  });

  it("takes the product whose name is the item's when several share the variation name", () => {
    const products = [product("A", "Đen", "Ghế xoay văn phòng"), product("B", "Đen", "Bàn làm việc")];

    const result = fillSkus([page([{ name: "Bàn làm việc", variant: "Đen" }])], products);

    expect(result.pages[0].items[0].sku).toBe("B");
  });

  it("leaves the item without a SKU, and says so, when the name does not settle which product it is", () => {
    const products = [product("A", "Đen", "Ghế xoay"), product("B", "Đen", "Bàn")];

    const result = fillSkus([page([{ name: "Kệ", variant: "Đen" }])], products);

    expect(result.pages[0].items[0].sku).toBeUndefined();
    expect(result.ambiguous).toEqual(["Kệ [Đen]"]);
  });

  it("does not mind that several products with the same variation share one SKU", () => {
    const result = fillSkus([page([{ name: "Ghế", variant: "Đen" }])], [product("A", "Đen"), product("A", "Đen")]);

    expect(result.pages[0].items[0].sku).toBe("A");
  });

  it("finds a product with no variation by its name", () => {
    const result = fillSkus([page([{ name: "Móc treo S đen", variant: "" }])], [product("MOC", null, "Móc treo S đen")]);

    expect(result.pages[0].items[0].sku).toBe("MOC");
  });

  it("lists the items it found no product for", () => {
    const result = fillSkus([page([{ name: "Lạ", variant: "Xanh" }, { name: "Ghế", variant: "Đen" }])], [product("GHE", "Đen")]);

    expect(result.unmatched).toEqual(["Lạ [Xanh]"]);
    expect(result.pages[0].items[0].sku).toBeUndefined();
    expect(result.pages[0].items[1].sku).toBe("GHE");
  });
});

describe("fillSkusFromProducts", () => {
  beforeEach(async () => {
    await prisma.product.deleteMany();
  });

  it("reads the active products of the shop", async () => {
    await prisma.product.create({ data: { sku: "GHE", productName: "Ghế", categoryName: "Đen", importPrice: 1, rawRowHash: "h1", sheetRowIndex: 1 } });
    await prisma.product.create({ data: { sku: "OLD", productName: "Ghế cũ", categoryName: "Trắng", importPrice: 1, rawRowHash: "h2", sheetRowIndex: 2, isActive: false } });

    const result = await fillSkusFromProducts([page([{ name: "Ghế", variant: "Đen" }, { name: "Ghế cũ", variant: "Trắng" }])]);

    expect(result.pages[0].items.map((item) => item.sku)).toEqual(["GHE", undefined]);
    expect(result.unmatched).toEqual(["Ghế cũ [Trắng]"]);
  });

  afterAll(async () => {
    await prisma.product.deleteMany();
    await prisma.$disconnect();
  });
});

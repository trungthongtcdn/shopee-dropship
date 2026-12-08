import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/db";
import { fillKiotCodes, fillKiotCodesFromProducts, type ProductRef } from "@/lib/waybill/productKiot";
import type { WaybillPage } from "@/lib/waybill/items";

const page = (items: { name: string; variant: string; quantity?: number; sku?: string; kiotCode?: string }[], pageIndex = 0): WaybillPage => ({
  pageIndex,
  shopeeOrderId: `ORDER${pageIndex}`,
  trackingCode: null,
  declaredTotalQuantity: items.length,
  items: items.map((item) => ({ quantity: 1, ...item })),
});

const product = (kiotCode: string | null, categoryName: string | null, productName = "Sản phẩm", isActive = true): ProductRef => ({
  sku: `sku-${kiotCode}-${categoryName}`,
  kiotCode,
  categoryName,
  productName,
  isActive,
});

// The labels carry no SKU table: the Mã Kiot of an item comes from the product list, by the
// variation name the label prints — the way the report finds the Mã Kiot of an order line.
describe("fillKiotCodes", () => {
  it("gives an item the Mã Kiot of the product whose variation name is the item's, whatever the spacing and case", () => {
    const result = fillKiotCodes([page([{ name: "Ghế", variant: "5  BÁNH   XE" }])], [product("Banh_Xe*5", "5 bánh xe")]);

    expect(result.pages[0].items[0].kiotCode).toBe("Banh_Xe*5");
    expect(result.unmatched).toEqual([]);
  });

  it("reads past a space the label's line wrap put inside a word", () => {
    const result = fillKiotCodes([page([{ name: "Xà đơn", variant: "Xà 80-130cm(Mú t Dài)" }])], [product("Xa80", "Xà 80-130cm (Mút Dài)")]);

    expect(result.pages[0].items[0].kiotCode).toBe("Xa80");
  });

  it("leaves an item that already has a SKU or a Mã Kiot alone", () => {
    const result = fillKiotCodes(
      [page([{ name: "A", variant: "Đen", sku: "OWN" }, { name: "B", variant: "Đen", kiotCode: "KEEP" }])],
      [product("OTHER", "Đen")]
    );

    expect(result.pages[0].items.map((item) => item.kiotCode)).toEqual([undefined, "KEEP"]);
  });

  it("does not change the pages it was given", () => {
    const pages = [page([{ name: "Ghế", variant: "Đen" }])];

    fillKiotCodes(pages, [product("Ghe_Den", "Đen")]);

    expect(pages[0].items[0].kiotCode).toBeUndefined();
  });

  it("takes the product whose name is the item's when several share the variation name", () => {
    const products = [product("Ghe_Den", "Đen", "Ghế xoay văn phòng"), product("Ban_Den", "Đen", "Bàn làm việc")];

    const result = fillKiotCodes([page([{ name: "Bàn làm việc", variant: "Đen" }])], products);

    expect(result.pages[0].items[0].kiotCode).toBe("Ban_Den");
  });

  it("leaves the item without a code, and says so, when the name does not settle which product it is", () => {
    const products = [product("Ghe_Den", "Đen", "Ghế xoay"), product("Ban_Den", "Đen", "Bàn")];

    const result = fillKiotCodes([page([{ name: "Kệ", variant: "Đen" }])], products);

    expect(result.pages[0].items[0].kiotCode).toBeUndefined();
    expect(result.ambiguous).toEqual(["Kệ [Đen]"]);
  });

  it("does not mind that several products with the variation name share one Mã Kiot", () => {
    const result = fillKiotCodes([page([{ name: "Ghế", variant: "Đen" }])], [product("Ghe_Den", "Đen"), { ...product("Ghe_Den", "Đen"), sku: "other" }]);

    expect(result.pages[0].items[0].kiotCode).toBe("Ghe_Den");
  });

  it("finds a product with no variation by its name", () => {
    const result = fillKiotCodes([page([{ name: "Móc treo S đen", variant: "" }])], [product("Moc_Treo", null, "Móc treo S đen")]);

    expect(result.pages[0].items[0].kiotCode).toBe("Moc_Treo");
  });

  it("prefers the products still in the list, and falls back to the ones the sync dropped", () => {
    const products = [product("Cu", "Đen", "Ghế", false), product("Moi", "Đen", "Ghế", true), product("Chi_Cu", "Trắng", "Ghế", false)];

    const result = fillKiotCodes([page([{ name: "Ghế", variant: "Đen" }, { name: "Ghế", variant: "Trắng" }])], products);

    expect(result.pages[0].items.map((item) => item.kiotCode)).toEqual(["Moi", "Chi_Cu"]);
  });

  it("does not use a product that has no Mã Kiot", () => {
    const result = fillKiotCodes([page([{ name: "Ghế", variant: "Đen" }])], [product(null, "Đen"), product("  ", "Đen")]);

    expect(result.pages[0].items[0].kiotCode).toBeUndefined();
    expect(result.unmatched).toEqual(["Ghế [Đen]"]);
  });

  it("lists the items it found no product for", () => {
    const result = fillKiotCodes([page([{ name: "Lạ", variant: "Xanh" }, { name: "Ghế", variant: "Đen" }])], [product("Ghe_Den", "Đen")]);

    expect(result.unmatched).toEqual(["Lạ [Xanh]"]);
    expect(result.pages[0].items[1].kiotCode).toBe("Ghe_Den");
  });
});

describe("fillKiotCodesFromProducts", () => {
  beforeEach(async () => {
    await prisma.product.deleteMany();
  });

  it("reads the products of the shop, the dropped ones too", async () => {
    await prisma.product.create({ data: { sku: "1", productName: "Ghế", categoryName: "Đen", kiotCode: "Ghe_Den", importPrice: 1, rawRowHash: "h1", sheetRowIndex: 1 } });
    await prisma.product.create({
      data: { sku: "2", productName: "Bàn", categoryName: "Trắng", kiotCode: "Ban_Trang", importPrice: 1, rawRowHash: "h2", sheetRowIndex: 2, isActive: false },
    });

    const result = await fillKiotCodesFromProducts([page([{ name: "Ghế", variant: "Đen" }, { name: "Bàn", variant: "Trắng" }])]);

    expect(result.pages[0].items.map((item) => item.kiotCode)).toEqual(["Ghe_Den", "Ban_Trang"]);
  });

  afterAll(async () => {
    await prisma.product.deleteMany();
    await prisma.$disconnect();
  });
});

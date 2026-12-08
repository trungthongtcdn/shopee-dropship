import { describe, it, expect } from "vitest";
import type { WaybillPage } from "@/lib/waybill/items";
import { applyKiotMap, KiotMap, parseKiotSheet, type KiotRecord } from "@/lib/waybill/kiotMap";

// Labels carry no SKU, but the product list says each product's Mã Kiot (written like a SKU:
// "A*2+B"): the price sheet is then asked about the Kiot code, not the SKU.
const SHEET = [
  ",mã hàng kiot,kho kiot,sku shopee,ghi chú,đơn vị TÍNH,Giá nhập MỚI NHẤT (t7),THE THAO,FASTFIX",
  ",1BanhXe,kho56,1BanhXe,,,4.150,khoLuan,khoLuan",
  ",Vi_Nau,kho56,Ví_Nâu_FORD,,,11000,khouni,khoLuan",
  ",Vi_Nau,kho56,Ví_Nâu_MAZDA,,,11000,khouni,khoLuan",
  ",quat10,khorem,Quạt 10,,,109000,khoLuan,khoLuan",
  ",Khan_To_Ong,kho56,Khan_A,,,9100,,",
  ",Khan_To_Ong,khorem,Khan_B,,,9100,,",
  ",Chan,kho56,Chan_A,,,1,khouni,",
  ",Chan,kho56,Chan_B,,,1,khoLuan,",
].join("\n");
const map = new KiotMap(parseKiotSheet(SHEET));

describe("KiotMap.resolveKiotCode", () => {
  it("finds the store of a Kiot code and a price, whichever SKU row it comes from", () => {
    expect(map.resolveKiotCode("Vi_Nau")).toMatchObject({ kiotCode: "Vi_Nau", store: "kho56", cost: 11000, conflict: false });
  });

  it("matches without case and diacritics, like the SKUs", () => {
    expect(map.resolveKiotCode("QUAT10")).toMatchObject({ kiotCode: "quat10", store: "khorem" });
  });

  it("takes the first store and says so when the rows of a code disagree", () => {
    expect(map.resolveKiotCode("Khan_To_Ong")).toMatchObject({ store: "kho56", conflict: true });
  });

  it("gives the kho gửi of a shop when all the rows of the code agree on it, and leaves it out when they do not", () => {
    const vi = map.resolveKiotCode("Vi_Nau");
    expect(vi?.deliveries).toEqual({ thethao: "khouni", fastfix: "khoLuan" });
    expect(vi?.conflict).toBe(false);

    const chan = map.resolveKiotCode("Chan");
    // THE THAO: khouni on one row, khoLuan on the other. FASTFIX: no value at all.
    expect(chan?.deliveries).toBeUndefined();
    expect(chan?.conflict).toBe(true);
  });

  it("knows nothing of a code the sheet does not list", () => {
    expect(map.resolveKiotCode("KhongCo")).toBeNull();
    expect(map.resolveKiotCode("")).toBeNull();
  });
});

const record = (sku: string, kiotCode: string, deliveries?: Record<string, string>): KiotRecord => ({ sku, kiotCode, store: "kho56", cost: null, ...(deliveries ? { deliveries } : {}) });

const pageWith = (items: { quantity: number; kiotCode?: string; sku?: string }[], extra: Partial<WaybillPage> = {}): WaybillPage => ({
  pageIndex: 0,
  shopeeOrderId: "O1",
  trackingCode: null,
  declaredTotalQuantity: items.length,
  items: items.map((item) => ({ name: "n", variant: "v", ...item })),
  ...extra,
});

describe("applyKiotMap for items that carry a Kiot code and no SKU", () => {
  it("gives the item a Kiot line with the code, the units and the store", () => {
    const result = applyKiotMap([pageWith([{ quantity: 2, kiotCode: "Vi_Nau" }])], map);

    expect(result.pages[0].items[0].kiotLines).toEqual([{ sku: "Vi_Nau", quantity: 2, kiotCode: "Vi_Nau", kiotStore: "kho56" }]);
    expect(result.missing).toEqual([]);
    expect(result.unknownCodes).toEqual([]);
  });

  it("cuts a combination into a line per Kiot product, with the units each takes", () => {
    const result = applyKiotMap([pageWith([{ quantity: 3, kiotCode: "1BanhXe*2+quat10" }])], map);

    expect(result.pages[0].items[0].kiotLines).toEqual([
      { sku: "1BanhXe", quantity: 6, kiotCode: "1BanhXe", kiotStore: "kho56", khoGiao: "khoLuan" },
      { sku: "quat10", quantity: 3, kiotCode: "quat10", kiotStore: "khorem", khoGiao: "khoLuan" },
    ]);
  });

  it("keeps the code of one the sheet does not list (the Mã Kiot is still known) and reports it", () => {
    const result = applyKiotMap([pageWith([{ quantity: 2, kiotCode: "KhongCo*2" }])], map);

    expect(result.pages[0].items[0].kiotLines).toEqual([{ sku: "KhongCo", quantity: 4, kiotCode: "KhongCo" }]);
    expect(result.unknownCodes).toEqual(["KhongCo"]);
    expect(result.missing).toEqual([]);
  });

  it("gives the kho gửi of the shop that sends the parcel", () => {
    const result = applyKiotMap([pageWith([{ quantity: 1, kiotCode: "Vi_Nau" }], { shopName: "FASTFIX.VN" })], map);

    expect(result.pages[0].items[0].kiotLines?.[0].khoGiao).toBe("khoLuan");
  });

  it("uses the SKU of the label when it has one, not the Kiot code", () => {
    const result = applyKiotMap([pageWith([{ quantity: 1, sku: "Quạt 10", kiotCode: "Vi_Nau" }])], new KiotMap([record("Quạt 10", "quat10")]));

    expect(result.pages[0].items[0].kiotLines?.[0].kiotCode).toBe("quat10");
  });
});

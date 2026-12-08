import { describe, it, expect } from "vitest";
import { groupWaybillPages, type WaybillPage } from "@/lib/waybill/items";

// [name, variant, quantity, Mã Kiot (absent: the sheet knows nothing of it)]
type Line = [string, string, number, string?];

let index = 0;
const order = (id: string, lines: Line[], extra: Partial<WaybillPage> = {}): WaybillPage => ({
  pageIndex: index++,
  shopeeOrderId: id,
  trackingCode: null,
  declaredTotalQuantity: lines.reduce((sum, line) => sum + line[2], 0),
  items: lines.map(([name, variant, quantity, kiotCode]) => ({
    name,
    variant,
    quantity,
    ...(kiotCode ? { kiotLines: [{ sku: kiotCode, quantity, kiotCode }] } : {}),
  })),
  ...extra,
});

const ids = (pages: WaybillPage[]) => groupWaybillPages(pages).map((group) => group.pages.map((page) => page.shopeeOrderId));

describe("groupWaybillPages with Mã Kiot", () => {
  it("puts the orders of one Mã Kiot together, then by variation name; identical orders stay one group", () => {
    const pages = [
      order("TOYOTA", [["Ví da", "Ví Nâu TOYOTA", 1, "Vi_Nau"]]),
      order("HONDA1", [["Ví da", "Ví Nâu HONDA", 1, "Vi_Nau"]]),
      order("VINFAST", [["Ví da", "Ví Nâu VINFAST", 1, "Vi_Nau"]]),
      order("HONDA2", [["Ví da", "Ví Nâu HONDA", 1, "Vi_Nau"]]),
    ];

    expect(ids(pages)).toEqual([["HONDA1", "HONDA2"], ["TOYOTA"], ["VINFAST"]]);
  });

  it("orders the Mã Kiot among themselves, not by how many orders each group has", () => {
    const pages = [
      order("BIG1", [["Ghế", "Đen", 1, "B_Big"]]),
      order("BIG2", [["Ghế", "Đen", 1, "B_Big"]]),
      order("BIG3", [["Ghế", "Đen", 1, "B_Big"]]),
      order("SMALL", [["Bàn", "Trắng", 1, "A_Small"]]),
    ];

    expect(ids(pages)).toEqual([["SMALL"], ["BIG1", "BIG2", "BIG3"]]);
  });

  it("keeps the variations of a Mã Kiot together even when the name of another Mã Kiot's variation sorts between theirs", () => {
    const pages = [
      order("HONDA", [["Ví da", "Ví Nâu HONDA", 1, "Vi_Nau"]]),
      order("KIA", [["Ví da", "Ví Nâu KIA", 1, "Vi_Kia"]]),
      order("VINFAST", [["Ví da", "Ví Nâu VINFAST", 1, "Vi_Nau"]]),
    ];

    // By name alone KIA would sit between HONDA and VINFAST.
    expect(ids(pages)).toEqual([["KIA"], ["HONDA"], ["VINFAST"]]);
  });

  it("puts the orders the sheet has no Mã Kiot for after the ones it has, the way they were ordered before (largest group first, then by name)", () => {
    const pages = [
      order("U_ONE", [["Ốc", "M6", 1]]),
      order("U_BIG1", [["Zeta", "Z", 1]]),
      order("U_BIG2", [["Zeta", "Z", 1]]),
      order("CODED", [["Ghế", "Đen", 1, "Ghe_Den"]]),
    ];

    expect(ids(pages)).toEqual([["CODED"], ["U_BIG1", "U_BIG2"], ["U_ONE"]]);
  });

  it("sorts an order of several products by its first product's Mã Kiot", () => {
    const pages = [
      order("MULTI", [["Ốc", "M6", 1, "A_Oc"], ["Đai", "to", 1, "Z_Dai"]]),
      order("PLAIN", [["Ghế", "Đen", 1, "M_Plain"]]),
    ];

    // Its first product by name and variation is "Đai to" (Z_Dai), not the smaller code A_Oc.
    expect(ids(pages)).toEqual([["PLAIN"], ["MULTI"]]);
  });

  it("still lists orders whose label hides products after every ordinary group", () => {
    const pages = [
      order("HIDDEN", [["Ốc", "M6", 1, "A_First"]], { declaredTotalQuantity: 6 }),
      order("ORDINARY", [["Ghế", "Đen", 1, "Z_Last"]]),
    ];

    expect(ids(pages)).toEqual([["ORDINARY"], ["HIDDEN"]]);
  });
});

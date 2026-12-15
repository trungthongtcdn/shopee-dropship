import { describe, it, expect } from "vitest";
import {
  cancelledNeedsTrackingCode,
  isDeliveryFailedCancellation,
  splitsDeliveryFailedFromCancelled,
} from "@/lib/cancellation/cancelledRules";
import type { IncomingRow } from "@/lib/sync/types";

function row(data: Record<string, string | number>): IncomingRow {
  return { rowIndex: 3, hash: "h", data };
}

describe("isDeliveryFailedCancellation", () => {
  it("is true when the cancel reason says Shopee cancelled the order for a failed delivery", () => {
    expect(
      isDeliveryFailedCancellation(
        row({ "Lý do hủy": "Tự động hủy bởi hệ thống Shopee  lí do là: Giao hàng thất bại" })
      )
    ).toBe(true);
  });

  it("ignores case and how the accents are encoded", () => {
    const decomposed = "tự động hủy bởi hệ thống shopee lí do là: GIAO HÀNG THẤT BẠI".normalize("NFD");
    expect(isDeliveryFailedCancellation(row({ "Lý do hủy": decomposed }))).toBe(true);
  });

  it("is false for the other ways an order gets cancelled", () => {
    expect(isDeliveryFailedCancellation(row({ "Lý do hủy": "Hủy bởi người mua  lí do là: Thay đổi đơn hàng" }))).toBe(false);
    expect(isDeliveryFailedCancellation(row({ "Lý do hủy": "Hủy bởi người bán  lí do là: Hết hàng" }))).toBe(false);
    expect(isDeliveryFailedCancellation(row({}))).toBe(false);
  });
});

describe("shop rules for the cancelled orders", () => {
  it("splits delivery failures out of the cancelled tab for shop 2 only (it has no 4.2 tab)", () => {
    expect(splitsDeliveryFailedFromCancelled("shop_2")).toBe(true);
    expect(splitsDeliveryFailedFromCancelled("shop_1")).toBe(false);
    expect(splitsDeliveryFailedFromCancelled("shop_3")).toBe(false);
  });

  it("lists only cancelled orders that have a tracking code for shop 1 only", () => {
    expect(cancelledNeedsTrackingCode("shop_1")).toBe(true);
    expect(cancelledNeedsTrackingCode("shop_2")).toBe(false);
  });
});

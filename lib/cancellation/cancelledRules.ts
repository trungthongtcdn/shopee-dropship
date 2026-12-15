import { prisma } from "@/lib/db";
import type { Prisma } from "@prisma/client";
import { getByHeader } from "@/lib/sync/headerLookup";
import type { IncomingRow } from "@/lib/sync/types";

// What Luân's table ("giao diện web drop") says about the "Đã huỷ" and "Giao thất bại" types
// of the Đơn hoàn huỷ page, which differs by shop because the two workbooks are laid out
// differently.

// Shop 2 (Top Value) has one cancellation tab, 5.1, and no separate delivery-failure tab:
// the orders Shopee cancelled because the delivery failed sit in 5.1 among the rest, marked
// by their cancel reason. The server sorts them out when the tab arrives.
const SHOPS_SPLITTING_DELIVERY_FAILED = new Set(["shop_2"]);

export function splitsDeliveryFailedFromCancelled(shopSlug: string): boolean {
  return SHOPS_SPLITTING_DELIVERY_FAILED.has(shopSlug);
}

// Shop 1 (Furni) lists every cancelled order on 4.1, shipped or not; only the ones that
// carry a tracking code (a parcel that went out and may come back) are wanted.
const SHOPS_CANCELLED_NEEDS_TRACKING = new Set(["shop_1"]);

export function cancelledNeedsTrackingCode(shopSlug: string): boolean {
  return SHOPS_CANCELLED_NEEDS_TRACKING.has(shopSlug);
}

const DELIVERY_FAILED_REASON = "giao hàng thất bại";

function normalizedText(value: unknown): string {
  return String(value ?? "").normalize("NFC").toLowerCase();
}

// "Tự động hủy bởi hệ thống Shopee  lí do là: Giao hàng thất bại" — the cancel reason of an
// order whose delivery failed. Matched on the words, not the whole sentence, and without
// regard to case or to how the accents are encoded.
export function isDeliveryFailedCancellation(row: IncomingRow): boolean {
  return normalizedText(getByHeader(row.data, "Lý do hủy")).includes(DELIVERY_FAILED_REASON);
}

// The page's "Giao thất bại" type and its "Đã huỷ" type list the same order once, under
// "Giao thất bại": shop 1's 4.1 and 4.2 both carry the orders Shopee cancelled after a failed
// delivery. A cancelled row whose order is already a delivery failure is left out.
export async function deliveryFailedOrderIds(): Promise<Set<string>> {
  const rows = await prisma.cancellation.findMany({
    where: { isActive: true, type: "delivery_failed" },
    select: { shopeeOrderId: true },
  });
  return new Set(rows.map((row) => row.shopeeOrderId));
}

// Prisma filter: a cancelled row has a tracking code. Rows of the other types pass.
export function cancelledHasTrackingWhere(): Prisma.CancellationWhereInput {
  return {
    OR: [{ type: { not: "cancelled" } }, { AND: [{ trackingCode: { not: null } }, { trackingCode: { not: "" } }] }],
  };
}

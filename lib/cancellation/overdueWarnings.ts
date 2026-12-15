import { prisma } from "@/lib/db";
import type { CancellationType } from "@prisma/client";
import { currentShopSlug } from "@/lib/shops/context";
import { cancelledHasTrackingWhere, cancelledNeedsTrackingCode, deliveryFailedOrderIds } from "@/lib/cancellation/cancelledRules";

// The thresholds requested by Luân: a "Trả hàng hoàn tiền" (THHT) row is
// overdue 5 days after the buyer's complaint; a "Giao thất bại" (4.2) row and
// a "Đã huỷ" row are overdue 1 day after Shopee marks the cancellation done —
// in all cases only while the order still has no "Trạng thái nhận huỷ" AND no
// "TT khiếu nại huỷ" filled in (i.e. nobody has started handling it yet).
type OverdueType = "returned_refunded" | "delivery_failed" | "cancelled";

const OVERDUE_TYPES: OverdueType[] = ["returned_refunded", "delivery_failed", "cancelled"];

const THRESHOLD_HOURS: Record<OverdueType, number> = {
  returned_refunded: 5 * 24,
  delivery_failed: 1 * 24,
  cancelled: 1 * 24,
};

// "Trạng thái Trả hàng/Hoàn tiền" while the parcel is still on its way back: there is nothing
// to receive yet, so nobody is late. Once the status moves on, the row counts again — from the
// same complaint date.
const BUYER_STILL_RETURNING = "người mua đang trả hàng";

function isBuyerStillReturning(returnRefundStatus: string | null): boolean {
  return (returnRefundStatus ?? "").normalize("NFC").trim().toLowerCase() === BUYER_STILL_RETURNING;
}

export interface OverdueWarningRow {
  cancellationId: number;
  shopeeOrderId: string;
  type: OverdueType;
  triggerAt: Date;
  daysOverdue: number;
  alreadyWarned: boolean;
}

// Shared by the AppHeader banner (every currently-overdue row, regardless of
// alreadyWarned) and the Zalo poller (which only acts on rows where
// alreadyWarned is false) — one query, two different filters on top of it,
// so the two surfaces can never disagree about what counts as overdue.
//
// Which "Đã huỷ" rows count follows the page (see loadCancellationRows): shop 1 only
// the ones with a tracking code, and never an order that is also a "Giao thất bại" row.
export async function loadOverdueWarnings(shopSlug: string = currentShopSlug()): Promise<OverdueWarningRow[]> {
  const types: CancellationType[] = OVERDUE_TYPES;
  const failedOrderIds = await deliveryFailedOrderIds();
  const found = await prisma.cancellation.findMany({
    where: {
      isActive: true,
      type: { in: types },
      ...(cancelledNeedsTrackingCode(shopSlug) ? cancelledHasTrackingWhere() : {}),
    },
    select: {
      id: true,
      shopeeOrderId: true,
      type: true,
      complaintAt: true,
      cancelledAt: true,
      overdueWarnedAt: true,
      returnRefundStatus: true,
    },
  });
  const rows = found.filter((row) => !(row.type === "cancelled" && failedOrderIds.has(row.shopeeOrderId)));
  if (rows.length === 0) return [];

  const orderIds = [...new Set(rows.map((r) => r.shopeeOrderId))];
  const orders = await prisma.order.findMany({
    where: { shopeeOrderId: { in: orderIds }, isActive: true },
    select: { shopeeOrderId: true, cancelReceiptStatus: true, cancelComplaintNote: true },
  });
  // Order is keyed by (shopeeOrderId, categoryName) — a multi-product order
  // has one row per product line. Unresolved means AT LEAST ONE line still
  // has both fields empty (err toward still warning rather than going quiet
  // just because one line of several got filled in).
  const unresolvedOrderIds = new Set(
    orders
      .filter((o) => o.cancelReceiptStatus === null && (o.cancelComplaintNote ?? "").trim() === "")
      .map((o) => o.shopeeOrderId)
  );

  const now = Date.now();
  const warnings: OverdueWarningRow[] = [];
  for (const row of rows) {
    if (row.type !== "returned_refunded" && row.type !== "delivery_failed" && row.type !== "cancelled") continue;
    if (!unresolvedOrderIds.has(row.shopeeOrderId)) continue;
    if (isBuyerStillReturning(row.returnRefundStatus)) continue;

    const triggerAt = row.type === "returned_refunded" ? row.complaintAt : row.cancelledAt;
    if (!triggerAt) continue;

    const hoursElapsed = (now - triggerAt.getTime()) / (1000 * 60 * 60);
    if (hoursElapsed < THRESHOLD_HOURS[row.type]) continue;

    warnings.push({
      cancellationId: row.id,
      shopeeOrderId: row.shopeeOrderId,
      type: row.type,
      triggerAt,
      daysOverdue: Math.floor(hoursElapsed / 24),
      alreadyWarned: row.overdueWarnedAt !== null,
    });
  }

  return warnings;
}

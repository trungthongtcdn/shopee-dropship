import { prisma } from "@/lib/db";
import { CancellationType } from "@prisma/client";
import { returnCodeSearchClauses } from "@/lib/cancellation/returnTrackingCodes";
import { cancelledHasTrackingWhere, deliveryFailedOrderIds } from "@/lib/cancellation/cancelledRules";

export interface CancellationFilters {
  // Empty = no filter (show every type).
  types: string[];
  q: string;
  // Shop 1 only lists cancelled orders that have a tracking code — see cancelledNeedsTrackingCode.
  cancelledNeedsTrackingCode?: boolean;
}

type RawSearchParams = Record<string, string | string[] | undefined>;

export function parseCancellationFilters(raw: RawSearchParams): CancellationFilters {
  const value = raw.type;
  const types = value === undefined ? [] : (Array.isArray(value) ? value : [value]).map((v) => v.trim()).filter(Boolean);
  const qValue = raw.q;
  const q = (Array.isArray(qValue) ? qValue[0] : qValue)?.trim() ?? "";
  return { types, q };
}

// The three types of the page (THHT, Giao thất bại, Đã huỷ) all come from this one table.
// A cancelled row is left out when the same order is already listed as a delivery failure,
// so an order never shows up under both; shop 1 also leaves out the ones without a tracking
// code (see cancelledNeedsTrackingCode).
export async function loadCancellationRows(filters: CancellationFilters) {
  const failedOrderIds = await deliveryFailedOrderIds();
  const rows = await prisma.cancellation.findMany({
    where: {
      isActive: true,
      ...(filters.types.length > 0 ? { type: { in: filters.types as CancellationType[] } } : {}),
      AND: [
        filters.cancelledNeedsTrackingCode ? cancelledHasTrackingWhere() : {},
        // trackingCode (outbound) and returnTrackingCode both live on this
        // same row, unlike the Report page where the equivalent search has
        // to cross a join — search by mã đơn hàng / mã vận đơn chiều đi /
        // mã vận đơn hoàn huỷ in one plain OR.
        filters.q
          ? {
              OR: [
                { shopeeOrderId: { contains: filters.q, mode: "insensitive" as const } },
                { trackingCode: { contains: filters.q, mode: "insensitive" as const } },
                ...returnCodeSearchClauses(filters.q),
              ],
            }
          : {},
      ],
    },
    orderBy: { orderDate: "desc" },
  });
  return rows.filter((row) => !(row.type === "cancelled" && failedOrderIds.has(row.shopeeOrderId)));
}

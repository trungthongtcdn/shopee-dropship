import { prisma } from "@/lib/db";
import { buildReportRows, type ReportRow } from "@/lib/report/buildReport";
import { loadCancellationSummaries } from "@/lib/report/cancellationLookup";
import { loadPriceHistory } from "@/lib/pricing/priceHistoryStore";
import { paidInFullBefore } from "@/lib/report/paidInFull";
import { currentShopSlug } from "@/lib/shops/context";
import { returnCodeSearchClauses } from "@/lib/cancellation/returnTrackingCodes";
import {
  buildOrderWhere,
  filtersOnLineDetails,
  isNoiseCancelledOrder,
  matchesDeliveryResultFilter,
  matchesPaymentMatchFilter,
  matchesStatusFilter,
  STATUS_OPTION_MAX_LENGTH,
  STATUS_OTHER_VALUE,
  type ReportFilters,
} from "@/lib/report/filters";

// Shared by the Report page and the Excel export route so both apply
// exactly the same filters — paymentMatch, status, and deliveryResult are
// all computed/grouped in memory (see matchesPaymentMatchFilter,
// matchesStatusFilter, matchesDeliveryResultFilter) rather than pushed
// fully into the DB query, so they're filtered here after the fetch.
// isNoiseCancelledOrder is always applied (not a togglable filter) — see
// its own comment in filters.ts.
export async function loadReportRows(filters: ReportFilters): Promise<ReportRow[]> {
  // The search box also matches "Mã vận đơn trả hàng" (returnTrackingCode),
  // which lives on Cancellation, not Order — resolve that match first so
  // buildOrderWhere can fold the matching shopeeOrderIds into its OR.
  const returnTrackingMatches = filters.q
    ? await prisma.cancellation.findMany({
        where: { isActive: true, OR: returnCodeSearchClauses(filters.q) },
        select: { shopeeOrderId: true },
      })
    : [];
  const returnTrackingMatchedOrderIds = [...new Set(returnTrackingMatches.map((c) => c.shopeeOrderId))];

  const [orders, products, payments] = await Promise.all([
    prisma.order.findMany({
      where: buildOrderWhere(filters, returnTrackingMatchedOrderIds),
      orderBy: { orderDate: "desc" },
    }),
    prisma.product.findMany({
      where: { isActive: true },
      select: { productName: true, categoryName: true, sku: true, kiotCode: true, collectPrice: true },
    }),
    prisma.paymentRecord.findMany({ select: { shopeeOrderId: true, sku: true, amount: true } }),
  ]);
  const orderIds = [...new Set(orders.map((o) => o.shopeeOrderId))];
  const [cancellationByOrderId, priceHistory, allLines] = await Promise.all([
    loadCancellationSummaries(orderIds),
    loadPriceHistory(),
    // A filter can leave out some lines of an order; which line a payment belongs to depends on all of them.
    prisma.order.findMany({
      where: { isActive: true, shopeeOrderId: { in: orderIds } },
      select: { shopeeOrderId: true, productName: true, categoryName: true, lineQuantity: true, orderQuantity: true },
    }),
  ]);

  return buildReportRows(orders, products, payments, cancellationByOrderId, {
    priceHistory,
    allLines,
    paidInFullBefore: paidInFullBefore(currentShopSlug()),
    includeNotSynced: !filtersOnLineDetails(filters),
  }).filter(
    (row) =>
      !isNoiseCancelledOrder(row) &&
      matchesPaymentMatchFilter(row.paymentMatch, filters.paymentMatch) &&
      matchesStatusFilter(row.status, filters.status) &&
      matchesDeliveryResultFilter(row.deliveryResult, filters.deliveryResult)
  );
}

export interface StatusFilterOption {
  value: string;
  label: string;
}

export async function loadOrderStatusFilterOptions(): Promise<StatusFilterOption[]> {
  const rows = await prisma.order.findMany({
    where: { isActive: true },
    select: { status: true },
    distinct: ["status"],
    orderBy: { status: "asc" },
  });
  const statuses = rows.map((row) => row.status).filter(Boolean);
  const options: StatusFilterOption[] = statuses
    .filter((status) => status.length <= STATUS_OPTION_MAX_LENGTH)
    .map((status) => ({ value: status, label: status }));

  if (statuses.some((status) => status.length > STATUS_OPTION_MAX_LENGTH)) {
    options.push({ value: STATUS_OTHER_VALUE, label: "Khác" });
  }
  return options;
}

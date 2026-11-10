import { deriveDeliveryResult, type DeliveryResult } from "./deliveryResult";
import type { CancellationSummary } from "./cancellationLookup";

export interface ReportOrderInput {
  id: number;
  shopeeOrderId: string;
  orderDate: Date | null;
  status: string;
  trackingCode: string | null;
  productName: string | null;
  categoryName: string | null;
  lineQuantity: number | null;
  sentAt: Date | null;
  sendStatus: string | null;
  paidAt: Date | null;
  cancelReceivedAt: Date | null;
  defectRate: number | null;
  cancelReceiptStatus: string | null;
  cancelComplaintNote: string | null;
  note: string | null;
  luanCheck: boolean;
  paidAmountOverride: number | null;
}

export interface ReportProductInput {
  categoryName: string | null;
  sku: string;
  kiotCode: string | null;
  collectPrice: number | null;
}

export interface ReportPaymentInput {
  shopeeOrderId: string;
  sku: string;
  amount: number | null;
}

export type PaymentMatch = "matched" | "not_matched";

export interface ReportRow {
  orderId: number;
  shopeeOrderId: string;
  orderDate: Date | null;
  status: string;
  deliveryResult: DeliveryResult;
  trackingCode: string | null;
  productName: string | null;
  categoryName: string | null;
  quantity: number | null;
  sku: string | null;
  kiotCode: string | null;
  amountDue: number | null;
  amountPaid: number | null;
  diffPercent: number | null;
  paymentMatch: PaymentMatch | null;
  cancelReceivedAt: Date | null;
  sentAt: Date | null;
  sendStatus: string | null;
  paidAt: Date | null;
  defectRate: number | null;
  cancelReceiptStatus: string | null;
  // From the returned_refunded Cancellation row, if any — Shopee's own
  // return-shipment tracking code, distinct from the outbound trackingCode
  // above. Shown next to "Trạng thái nhận huỷ" in the Report table.
  returnTrackingCode: string | null;
  cancelComplaintNote: string | null;
  note: string | null;
  luanCheck: boolean;
  paidAmountOverride: number | null;
}

// The report has one row per order LINE (each SKU of an order is its own row), so the number of
// rows is not the number of orders: an order with three SKUs is three rows, one order.
export function countOrders(rows: readonly Pick<ReportRow, "shopeeOrderId">[]): number {
  return new Set(rows.map((row) => row.shopeeOrderId)).size;
}

// Confirmed business rule: >2% difference in EITHER direction is a mismatch.
const PAYMENT_MATCH_TOLERANCE = 0.02;

function normalizeCategoryName(value: string) {
  return value.trim().toLowerCase();
}

// (shopeeOrderId, sku) — not shopeeOrderId alone. A multi-line order has a
// separate payment amount per product line (same sku as the joined
// Product), so the lookup must be per line, not per order — see
// applyPaymentPayload's comment in lib/sync/apply.ts for the full story.
function paymentKey(shopeeOrderId: string, sku: string) {
  return `${shopeeOrderId}::${sku}`;
}

export function buildReportRows(
  orders: ReportOrderInput[],
  products: ReportProductInput[],
  payments: ReportPaymentInput[],
  cancellationByOrderId: Map<string, CancellationSummary> = new Map()
): ReportRow[] {
  const productByCategory = new Map(
    products.filter((product) => product.categoryName).map((product) => [normalizeCategoryName(product.categoryName!), product])
  );
  const paymentByKey = new Map(payments.map((payment) => [paymentKey(payment.shopeeOrderId, payment.sku), payment.amount]));

  return orders.map((order) => {
    const product = order.categoryName ? productByCategory.get(normalizeCategoryName(order.categoryName)) : undefined;
    const quantity = order.lineQuantity ?? 1;
    const amountDue = product?.collectPrice != null ? product.collectPrice * quantity : null;
    const syncedAmountPaid = product ? (paymentByKey.get(paymentKey(order.shopeeOrderId, product.sku)) ?? null) : null;
    const amountPaid = order.paidAmountOverride ?? syncedAmountPaid;

    let diffPercent: number | null = null;
    let paymentMatch: PaymentMatch | null = null;
    if (amountDue !== null && amountDue !== 0 && amountPaid !== null) {
      diffPercent = (amountPaid - amountDue) / amountDue;
      paymentMatch = Math.abs(diffPercent) <= PAYMENT_MATCH_TOLERANCE ? "matched" : "not_matched";
    }

    const cancellation = cancellationByOrderId.get(order.shopeeOrderId);

    return {
      orderId: order.id,
      shopeeOrderId: order.shopeeOrderId,
      orderDate: order.orderDate,
      status: order.status,
      deliveryResult: deriveDeliveryResult(cancellation?.types ?? []),
      trackingCode: order.trackingCode,
      productName: order.productName,
      categoryName: order.categoryName,
      quantity: order.lineQuantity,
      sku: product?.sku ?? null,
      kiotCode: product?.kiotCode ?? null,
      amountDue,
      amountPaid,
      diffPercent,
      paymentMatch,
      cancelReceivedAt: order.cancelReceivedAt,
      sentAt: order.sentAt,
      sendStatus: order.sendStatus,
      paidAt: order.paidAt,
      defectRate: order.defectRate,
      cancelReceiptStatus: order.cancelReceiptStatus,
      returnTrackingCode: cancellation?.returnTrackingCode ?? null,
      cancelComplaintNote: order.cancelComplaintNote,
      note: order.note,
      luanCheck: order.luanCheck,
      paidAmountOverride: order.paidAmountOverride,
    };
  });
}

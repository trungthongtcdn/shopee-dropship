import { deriveDeliveryResult, type DeliveryResult } from "./deliveryResult";
import type { CancellationSummary } from "./cancellationLookup";
import { assignPayments, lineKey, productMatcher, type LineInput, type ReportPaymentInput, type ReportProductInput } from "./matching";
import { priceOn, type PricePoint } from "@/lib/pricing/priceHistory";
import { vnDateText } from "@/lib/format/vnTime";

export type { ReportPaymentInput, ReportProductInput };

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

export interface ReportContext {
  // Price changes per SKU; a SKU without any is priced at its current collectPrice.
  priceHistory?: Map<string, PricePoint[]>;
  // Every line of the orders shown, including those a filter left out.
  allLines?: LineInput[];
  // Vietnamese day (yyyy-mm-dd): an order placed before it counts as paid in full, whatever the
  // money received, as long as some money was received (see lib/report/paidInFull.ts).
  paidInFullBefore?: string | null;
}

export function buildReportRows(
  orders: ReportOrderInput[],
  products: ReportProductInput[],
  payments: ReportPaymentInput[],
  cancellationByOrderId: Map<string, CancellationSummary> = new Map(),
  { priceHistory = new Map(), allLines = orders, paidInFullBefore = null }: ReportContext = {}
): ReportRow[] {
  const match = productMatcher(products);
  const { amountByLine } = assignPayments(allLines, products, payments);
  const productsByCode = new Map<string, ReportProductInput[]>();
  for (const product of products) {
    if (product.kiotCode) productsByCode.set(product.kiotCode, [...(productsByCode.get(product.kiotCode) ?? []), product]);
  }

  const priceOf = (product: ReportProductInput, date: string | null) => {
    const history = priceHistory.get(product.sku);
    return history?.length ? priceOn(history, date) : product.collectPrice;
  };
  // A SKU's own price; without one, the price of its Kiot code if that code has only one.
  const unitPrice = (product: ReportProductInput, kiotCode: string | null, date: string | null) => {
    const own = priceOf(product, date);
    if (own !== null || !kiotCode) return own;
    const prices = new Set((productsByCode.get(kiotCode) ?? []).map((other) => priceOf(other, date)).filter((price) => price !== null));
    return prices.size === 1 ? [...prices][0] : null;
  };

  return orders.map((order) => {
    const { product, kiotCode } = match(order);
    const quantity = order.lineQuantity ?? 1;
    const orderDay = order.orderDate ? vnDateText(order.orderDate) : null;
    const price = product ? unitPrice(product, kiotCode, orderDay) : null;
    const amountDue = price !== null ? price * quantity : null;
    const syncedAmountPaid = amountByLine.get(lineKey(order)) ?? null;
    const amountPaid = order.paidAmountOverride ?? syncedAmountPaid;

    let diffPercent: number | null = null;
    let paymentMatch: PaymentMatch | null = null;
    if (amountDue !== null && amountDue !== 0 && amountPaid !== null) {
      diffPercent = (amountPaid - amountDue) / amountDue;
      paymentMatch = Math.abs(diffPercent) <= PAYMENT_MATCH_TOLERANCE ? "matched" : "not_matched";
    }
    if (paidInFullBefore && orderDay !== null && orderDay < paidInFullBefore && amountPaid !== null && amountPaid > 0) {
      paymentMatch = "matched";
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
      kiotCode,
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

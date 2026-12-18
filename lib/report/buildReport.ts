import { deriveDeliveryResult, type DeliveryResult } from "./deliveryResult";
import type { CancellationSummary } from "./cancellationLookup";
import {
  assignPayments,
  findMissingLinePayments,
  lineKey,
  productMatcher,
  type LineInput,
  type ReportPaymentInput,
  type ReportProductInput,
} from "./matching";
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
  // Items Shopee shipped in the whole order; lets the report notice a line the order list lacks.
  orderQuantity?: number | null;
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

// Status of a row the order list does not have (see ReportRow.notSynced).
export const NOT_SYNCED_STATUS = "Chưa đồng bộ";

export interface ReportRow {
  // A row made up for a line the order list lacks has no order behind it: its id is negative and
  // unique among the rows built together, and nothing about it can be edited.
  orderId: number;
  notSynced: boolean;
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
  // Add a "Chưa đồng bộ" row for each line the order list is missing, known from money received
  // under a SKU none of the order's lines has (default true).
  includeNotSynced?: boolean;
}

export function buildReportRows(
  orders: ReportOrderInput[],
  products: ReportProductInput[],
  payments: ReportPaymentInput[],
  cancellationByOrderId: Map<string, CancellationSummary> = new Map(),
  { priceHistory = new Map(), allLines = orders, paidInFullBefore = null, includeNotSynced = true }: ReportContext = {}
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

  // What a line is worth, and whether the money received matches it.
  const settle = (
    product: ReportProductInput | undefined,
    kiotCode: string | null,
    quantity: number | null,
    orderDay: string | null,
    amountPaid: number | null
  ) => {
    const price = product ? unitPrice(product, kiotCode, orderDay) : null;
    const amountDue = price !== null && quantity !== null ? price * quantity : null;

    let diffPercent: number | null = null;
    let paymentMatch: PaymentMatch | null = null;
    if (amountDue !== null && amountDue !== 0 && amountPaid !== null) {
      diffPercent = (amountPaid - amountDue) / amountDue;
      paymentMatch = Math.abs(diffPercent) <= PAYMENT_MATCH_TOLERANCE ? "matched" : "not_matched";
    }
    if (paidInFullBefore && orderDay !== null && orderDay < paidInFullBefore && amountPaid !== null && amountPaid > 0) {
      paymentMatch = "matched";
    }
    return { amountDue, diffPercent, paymentMatch };
  };

  const missingByOrder = new Map<string, ReturnType<typeof findMissingLinePayments>>();
  if (includeNotSynced) {
    for (const missing of findMissingLinePayments(allLines, products, payments)) {
      missingByOrder.set(missing.shopeeOrderId, [...(missingByOrder.get(missing.shopeeOrderId) ?? []), missing]);
    }
  }
  const lastLineOf = new Map(orders.map((order, index) => [order.shopeeOrderId, index]));
  let notSyncedCount = 0;

  return orders.flatMap((order, index) => {
    const { product, kiotCode } = match(order);
    const quantity = order.lineQuantity ?? 1;
    const orderDay = order.orderDate ? vnDateText(order.orderDate) : null;
    const syncedAmountPaid = amountByLine.get(lineKey(order)) ?? null;
    const amountPaid = order.paidAmountOverride ?? syncedAmountPaid;
    const { amountDue, diffPercent, paymentMatch } = settle(product, kiotCode, quantity, orderDay, amountPaid);

    const cancellation = cancellationByOrderId.get(order.shopeeOrderId);
    const deliveryResult = deriveDeliveryResult(cancellation?.types ?? []);

    const row: ReportRow = {
      orderId: order.id,
      notSynced: false,
      shopeeOrderId: order.shopeeOrderId,
      orderDate: order.orderDate,
      status: order.status,
      deliveryResult,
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
    if (lastLineOf.get(order.shopeeOrderId) !== index) return [row];

    // The order's last line: the lines the order list lacks follow it.
    const notSynced = (missingByOrder.get(order.shopeeOrderId) ?? []).map((missing): ReportRow => {
      notSyncedCount += 1;
      return {
        orderId: -notSyncedCount,
        notSynced: true,
        shopeeOrderId: order.shopeeOrderId,
        orderDate: order.orderDate,
        status: NOT_SYNCED_STATUS,
        deliveryResult,
        trackingCode: order.trackingCode,
        productName: missing.product?.productName ?? null,
        categoryName: missing.product?.categoryName ?? null,
        quantity: missing.quantity,
        sku: missing.sku,
        kiotCode: missing.product?.kiotCode ?? null,
        ...settle(missing.product, missing.product?.kiotCode ?? null, missing.quantity, orderDay, missing.amount),
        amountPaid: missing.amount,
        cancelReceivedAt: null,
        sentAt: order.sentAt,
        sendStatus: order.sendStatus,
        paidAt: null,
        defectRate: null,
        cancelReceiptStatus: null,
        returnTrackingCode: cancellation?.returnTrackingCode ?? null,
        cancelComplaintNote: null,
        note: null,
        luanCheck: false,
        paidAmountOverride: null,
      };
    });
    return [row, ...notSynced];
  });
}

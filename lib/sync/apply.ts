import { Prisma, CancellationType, CancelReceiptStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import { markBuyerCancelledReturnsNotNeeded } from "@/lib/cancellation/buyerCancelledReturn";
import { computeSyncDiff } from "@/lib/sync/diff";
import { collapseRowsByOrder, returnTrackingCodesOf } from "@/lib/sync/collapseRows";
import { getByHeader, getString, getDate, getInt } from "@/lib/sync/headerLookup";
import type { IncomingRow, SyncTab } from "@/lib/sync/types";
import { BASE_DATE, recordPrice, sheetDateText } from "@/lib/pricing/priceHistory";
import { loadPriceHistory, savePriceHistory } from "@/lib/pricing/priceHistoryStore";
import { recordSyncReceipt } from "@/lib/sync/receipts";
import { productMatcher } from "@/lib/report/matching";
import { vnDateText } from "@/lib/format/vnTime";
import { currentShopSlug } from "@/lib/shops/context";
import { isDeliveryFailedCancellation, splitsDeliveryFailedFromCancelled } from "@/lib/cancellation/cancelledRules";

interface RowError {
  identifier: string;
  error: string;
}

// Counts reflect rows that actually completed their write (and their sync_log
// entry) without throwing — not the pre-write diff sizes. A row whose write
// fails lands in `rowErrors` and is excluded from these counts.
export interface ApplyResult {
  inserted: number;
  updated: number;
  softDeleted: number;
  rowErrors: RowError[];
}

interface TabDelegate {
  findMany: (args: unknown) => Promise<Record<string, unknown>[]>;
  findFirst: (args: unknown) => Promise<({ id: number } & Record<string, unknown>) | null>;
  create: (args: unknown) => Promise<Record<string, unknown>>;
  update: (args: unknown) => Promise<Record<string, unknown>>;
}

function toJsonSafe(value: Record<string, unknown>): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value));
}

async function applyTabPayload(
  tab: SyncTab,
  delegate: TabDelegate,
  selectFields: string[],
  keyOfExisting: (row: Record<string, unknown>) => string,
  keyOf: (row: IncomingRow) => string,
  whereOf: (row: IncomingRow) => Record<string, unknown>,
  mapRow: (row: IncomingRow) => Record<string, unknown>,
  rows: IncomingRow[],
  // Scopes which existing rows this sync is even allowed to see. Required for
  // the cancellation family, where three sheet tabs share one table: without
  // this, syncing "delivery_failed" would see "cancelled" rows for the same
  // order as stale leftovers and soft-delete them.
  scopeWhere: Record<string, unknown> = {},
  // `revive`: a row that comes back after being soft-deleted is switched on again instead of
  // created anew (needed where the key is unique, or the create can only fail).
  // `refuseMassDelete`: a broken sheet (no rows, or most rows gone) deletes nothing.
  safety: { revive?: boolean; refuseMassDelete?: boolean } = {}
): Promise<ApplyResult> {
  const existingRows = await delegate.findMany({
    where: { isActive: true, ...scopeWhere },
    select: Object.fromEntries([...selectFields, "rawRowHash"].map((field) => [field, true])),
  });

  const existing = existingRows.map((row) => ({
    key: keyOfExisting(row),
    hash: String(row.rawRowHash),
  }));

  // Soft-deletes only carry the diff key (built from existing rows), not the
  // original field values, so keep a lookup back to a where-clause fragment
  // for rows whose key isn't a single unique DB column (e.g. composite keys).
  const whereByExistingKey = new Map<string, Record<string, unknown>>(
    existingRows.map((row) => [keyOfExisting(row), Object.fromEntries(selectFields.map((field) => [field, row[field]]))])
  );

  const diff = computeSyncDiff(existing, rows, keyOf);
  const rowErrors: RowError[] = [];
  let inserted = 0;
  let updated = 0;
  let softDeleted = 0;

  for (const row of diff.inserts) {
    try {
      const dead = safety.revive ? await delegate.findFirst({ where: { ...whereOf(row), isActive: false } }) : null;
      if (dead) {
        const revived = await delegate.update({ where: { id: dead.id }, data: { ...mapRow(row), isActive: true, deletedAt: null } });
        await prisma.syncLog.create({
          data: {
            sourceTab: tab,
            sheetRowIndex: row.rowIndex,
            changeType: "update",
            oldValue: toJsonSafe(dead),
            newValue: toJsonSafe(revived),
          },
        });
        updated += 1;
        continue;
      }
      const created = await delegate.create({ data: mapRow(row) });
      await prisma.syncLog.create({
        data: { sourceTab: tab, sheetRowIndex: row.rowIndex, changeType: "insert", newValue: toJsonSafe(created) },
      });
      inserted += 1;
    } catch (error) {
      rowErrors.push({ identifier: String(row.rowIndex), error: error instanceof Error ? error.message : String(error) });
    }
  }

  for (const row of diff.updates) {
    try {
      const before = await delegate.findFirst({ where: { ...whereOf(row), isActive: true } });
      if (!before) continue;
      const updatedRow = await delegate.update({ where: { id: before.id }, data: mapRow(row) });
      await prisma.syncLog.create({
        data: {
          sourceTab: tab,
          sheetRowIndex: row.rowIndex,
          changeType: "update",
          oldValue: toJsonSafe(before),
          newValue: toJsonSafe(updatedRow),
        },
      });
      updated += 1;
    } catch (error) {
      rowErrors.push({ identifier: String(row.rowIndex), error: error instanceof Error ? error.message : String(error) });
    }
  }

  const gone = diff.softDeletes.length;
  const refused =
    safety.refuseMassDelete && gone > 0 && (rows.length === 0 || (existing.length >= 10 && gone > existing.length / 2));
  if (refused) {
    rowErrors.push({
      identifier: "mass-delete",
      error: `không xoá ${gone}/${existing.length} dòng: tab gửi lên ${rows.length} dòng, kiểm tra lại sheet`,
    });
  }

  for (const key of refused ? [] : diff.softDeletes) {
    try {
      const where = whereByExistingKey.get(key);
      if (!where) continue;
      const before = await delegate.findFirst({ where: { ...where, isActive: true } });
      if (!before) continue;
      await delegate.update({ where: { id: before.id }, data: { isActive: false, deletedAt: new Date() } });
      await prisma.syncLog.create({
        data: { sourceTab: tab, sheetRowIndex: Number(before.sheetRowIndex), changeType: "delete", oldValue: toJsonSafe(before) },
      });
      softDeleted += 1;
    } catch (error) {
      rowErrors.push({ identifier: key, error: error instanceof Error ? error.message : String(error) });
    }
  }

  return { inserted, updated, softDeleted, rowErrors };
}

// Header aliases below are exact strings read from the live Shopee sheet
// (tabs "2. Danh sách đơn hàng", "3. Đơn hàng đã giao", "4.2 Giao thất bại",
// "6. Check tồn kho dự kiến"). Capitalization is inconsistent between tabs in
// the source sheet itself (e.g. "Mã Kiện Hàng" vs "Mã kiện hàng"), which is
// why lookups go through getByHeader's case-insensitive matching rather than
// exact keys. "4.1 Đơn hủy" and "5. Trả hàng/hoàn tiền" were not inspected
// directly — they're assumed to share 4.2's column layout (same workbook,
// same template) and reuse the same alias list.

function mapOrderRow(row: IncomingRow) {
  return {
    sheetRowIndex: row.rowIndex,
    rawRowHash: row.hash,
    shopeeOrderId: String(getByHeader(row.data, "Mã đơn hàng") ?? ""),
    packageCode: getString(row.data, "Mã Kiện Hàng"),
    orderDate: getDate(row.data, "Ngày đặt hàng"),
    status: getString(row.data, "Trạng Thái Đơn Hàng") ?? "",
    trackingCode: getString(row.data, "Mã vận đơn"),
    carrier: getString(row.data, "Đơn Vị Vận Chuyển"),
    deliveryMethod: getString(row.data, "Phương thức giao hàng"),
    expectedDeliveryDate: getDate(row.data, "Ngày giao hàng dự kiến"),
    orderQuantity: getInt(row.data, "Số lượng sản phẩm 1 đơn"),
    productName: getString(row.data, "Tên sản phẩm"),
    // Part of this table's unique constraint — normalized to "" rather than
    // left null, since Postgres treats every NULL as distinct in a unique
    // index (two "no variant" lines of the same order would not collide).
    categoryName: getString(row.data, "Tên phân loại hàng") ?? "",
    lineQuantity: getInt(row.data, "Số lượng"),
  };
}

function mapDeliveredOrderRow(row: IncomingRow) {
  return {
    sheetRowIndex: row.rowIndex,
    rawRowHash: row.hash,
    shopeeOrderId: String(getByHeader(row.data, "Mã đơn hàng") ?? ""),
    packageCode: getString(row.data, "Mã Kiện Hàng"),
    orderDate: getDate(row.data, "Ngày đặt hàng"),
    status: getString(row.data, "Trạng Thái Đơn Hàng") ?? "",
    trackingCode: getString(row.data, "Mã vận đơn"),
    carrier: getString(row.data, "Đơn Vị Vận Chuyển"),
    deliveredAt: getDate(row.data, "Thời gian giao hàng"),
    completedAt: getDate(row.data, "Thời gian hoàn thành đơn hàng"),
    returnRefundStatus: getString(row.data, "Trạng thái Trả hàng/Hoàn tiền"),
    productName: getString(row.data, "Tên sản phẩm"),
    warehouseName: getString(row.data, "Tên kho hàng"),
    // Same normalization as Order.categoryName — part of this table's unique
    // constraint, so "" rather than null to avoid Postgres's NULL-is-distinct
    // behavior in unique indexes.
    categoryName: getString(row.data, "Tên phân loại hàng") ?? "",
  };
}

function mapCancellationRow(type: CancellationType) {
  return (row: IncomingRow) => ({
    sheetRowIndex: row.rowIndex,
    rawRowHash: row.hash,
    shopeeOrderId: String(getByHeader(row.data, "Mã đơn hàng") ?? ""),
    type,
    packageCode: getString(row.data, "Mã Kiện Hàng"),
    orderDate: getDate(row.data, "Ngày đặt hàng"),
    status: getString(row.data, "Trạng Thái Đơn Hàng"),
    // "Lý do hủy" (4.1), "Nhận xét từ Người mua" (4.2), and "Ghi chú của
    // Người mua khi trả hàng" (5) are different real headers for the same
    // kind of free-text buyer note — merged into one field.
    buyerNote: getString(row.data, "Nhận xét từ Người mua", "Lý do hủy", "Ghi chú của Người mua khi trả hàng"),
    // "Mã vận đơn"/"Đơn Vị Vận Chuyển" (4.1/4.2) are the outbound tracking
    // info; tab 5 names the same concept "Mã vận đơn giao hàng"/"Đơn vị vận
    // chuyển giao hàng" since it also has a separate RETURN shipment below.
    trackingCode: getString(row.data, "Mã vận đơn", "Mã vận đơn giao hàng"),
    carrier: getString(row.data, "Đơn Vị Vận Chuyển", "Đơn vị vận chuyển giao hàng"),
    expectedDeliveryDate: getDate(row.data, "Ngày giao hàng dự kiến"),
    deliveredAt: getDate(row.data, "Thời gian giao hàng"),
    // Real header spells "hủy" (mark on u), not "huỷ" (mark on y) — the two
    // look identical but are different Unicode sequences and do not match.
    cancelledAt: getDate(row.data, "Ngày hủy thành công"),
    productName: getString(row.data, "Tên sản phẩm"),
    warehouseName: getString(row.data, "Tên kho hàng"),
    // Tab 5 names this column "Phân loại hàng" (no "Tên" prefix), unlike
    // every other tab's "Tên phân loại hàng".
    categoryName: getString(row.data, "Tên phân loại hàng", "Phân loại hàng"),
    lineQuantity: getInt(row.data, "Số lượng"),
    returnedQuantity: getInt(row.data, "Số lượng sản phẩm được hoàn trả", "Số lượng Hoàn"),
    returnRefundStatus: getString(row.data, "Trạng thái Trả hàng/Hoàn tiền"),
    // "NCC note" and "Note" are two distinct columns on the same sheet (4.1/
    // 4.2) — the supplier's own note vs. Shopee/internal's, not two names
    // for the same thing. Do not merge these into one field.
    supplierNote: getString(row.data, "NCC note"),
    shopeeNote: getString(row.data, "Note"),
    // Everything below is specific to "5. Trả hàng/hoàn tiền" — its own
    // complaint/refund workflow, absent from 4.1/4.2. Synced now even though
    // no dashboard page reads these fields yet.
    complaintId: getString(row.data, "Mã số khiếu nại"),
    buyerName: getString(row.data, "Người Mua"),
    sku: getString(row.data, "SKU sản phẩm"),
    unitPrice: getInt(row.data, "Đơn Giá"),
    complaintAt: getDate(row.data, "Thời gian khiếu nại"),
    fullOrderReturn: getString(row.data, "Trả hàng/Hoàn tiền toàn bộ Đơn Hàng?"),
    returnMethod: getString(row.data, "Phương án"),
    returnReason: getString(row.data, "Lí do Trả hàng/Hoàn tiền"),
    // Distinct from returnReason above — this is why the buyer opened a
    // complaint, not the reason category for the return/refund itself.
    complaintReason: getString(row.data, "Lí Do Khiếu Nại"),
    respondByAt: getDate(row.data, "Người Bán cần phản hồi trước"),
    refundAmount: getInt(row.data, "Tổng số tiền Hoàn trả"),
    refundedAt: getDate(row.data, "Thời gian hoàn tiền"),
    returnCarrier: getString(row.data, "Đơn vị vận chuyển trả hàng"),
    returnTrackingCode: getString(row.data, "Mã vận đơn trả hàng"),
    returnTrackingCodes: returnTrackingCodesOf(row),
    returnStatus: getString(row.data, "Trạng thái trả hàng"),
    returnCompletedAt: getDate(row.data, "Thời gian hoàn trả hàng thành công"),
    totalValue: getInt(row.data, "Tổng Giá Trị"),
    complaintStatus: getString(row.data, "Trạng thái xử lý khiếu nại"),
  });
}

function mapProductRow(row: IncomingRow) {
  return {
    sheetRowIndex: row.rowIndex,
    rawRowHash: row.hash,
    sku: String(getByHeader(row.data, "MII - Mã phân loại") ?? ""),
    parentSku: getString(row.data, "MII - Mã sản phẩm"),
    productName: getString(row.data, "Tên sản phẩm") ?? "",
    categoryName: getString(row.data, "Tên phân loại"),
    importPrice: getInt(row.data, "Giá nhập chưa VAT") ?? 0,
  };
}

// One order id can span multiple sheet rows — one per product/variant line —
// so the diff key (and the DB unique constraint) is the pair, not the order
// id alone. Two lines of the same order with the same category name would
// still collide; there is no more granular stable identifier on this tab.
function orderKey(shopeeOrderId: string, categoryName: string) {
  return JSON.stringify([shopeeOrderId, categoryName]);
}

const keyOfOrderRow = (row: IncomingRow) =>
  orderKey(String(getByHeader(row.data, "Mã đơn hàng") ?? ""), getString(row.data, "Tên phân loại hàng") ?? "");
const keyOfExistingOrderRow = (row: Record<string, unknown>) =>
  orderKey(String(row.shopeeOrderId), String(row.categoryName ?? ""));
const whereOfOrderRow = (row: IncomingRow) => ({
  shopeeOrderId: String(getByHeader(row.data, "Mã đơn hàng") ?? ""),
  categoryName: getString(row.data, "Tên phân loại hàng") ?? "",
});

const keyOfProductRow = (row: IncomingRow) => String(getByHeader(row.data, "MII - Mã phân loại") ?? "");
const keyOfExistingProductRow = (row: Record<string, unknown>) => String(row.sku);
const whereOfProductRow = (row: IncomingRow) => ({ sku: keyOfProductRow(row) });

// Each of the three "cancellation family" sheet tabs mirrors into the same
// table, distinguished by `type` — the diff key and DB uniqueness are scoped
// per type, so the same order id can appear once per type without colliding.
function cancellationKey(shopeeOrderId: string, type: CancellationType) {
  return JSON.stringify([shopeeOrderId, type]);
}

function keyOfCancellationRow(type: CancellationType) {
  return (row: IncomingRow) => cancellationKey(String(getByHeader(row.data, "Mã đơn hàng") ?? ""), type);
}

function keyOfExistingCancellationRow(row: Record<string, unknown>) {
  return cancellationKey(String(row.shopeeOrderId), row.type as CancellationType);
}

function whereOfCancellationRow(type: CancellationType) {
  return (row: IncomingRow) => ({
    shopeeOrderId: String(getByHeader(row.data, "Mã đơn hàng") ?? ""),
    type,
  });
}

// Operational fields a placeholder row (created by applyWaybillConfirmation
// for an order the Zalo waybill PDF named before this sheet ever synced it
// in — see lib/zalo/poller.ts) may be carrying that the real sheet sync
// below never touches on its own. Carried forward onto every real line of
// the order once it syncs in for real, so nothing set on the placeholder
// (via the Zalo confirmation itself, or a manual RowEditor edit made while
// it was still a placeholder) gets lost when it's replaced.
const PLACEHOLDER_CARRY_FORWARD_FIELDS = [
  "sentAt",
  "sendStatus",
  "paidAt",
  "cancelReceivedAt",
  "defectRate",
  "cancelReceiptStatus",
  "cancelComplaintNote",
  "note",
  "luanCheck",
] as const;

export async function applyOrdersPayload(rows: IncomingRow[]) {
  const orderIds = [...new Set(rows.map((row) => String(getByHeader(row.data, "Mã đơn hàng") ?? "")))].filter(Boolean);

  // A placeholder's categoryName is always "" (the PDF has no line-item
  // breakdown), which won't generally match the real sheet row's
  // categoryName — so the normal diff/upsert below would just insert a
  // fresh row alongside it instead of updating it. Delete the placeholder
  // first (so every real line becomes a plain insert) and reapply its
  // carried-forward fields to the whole order afterward instead of trying
  // to merge it into one specific line.
  const placeholders =
    orderIds.length === 0
      ? []
      : await prisma.order.findMany({ where: { shopeeOrderId: { in: orderIds }, isPlaceholder: true, isActive: true } });

  if (placeholders.length > 0) {
    await prisma.order.deleteMany({ where: { id: { in: placeholders.map((p) => p.id) } } });
  }

  const result = await applyTabPayload(
    "orders",
    prisma.order as unknown as TabDelegate,
    ["shopeeOrderId", "categoryName"],
    keyOfExistingOrderRow,
    keyOfOrderRow,
    whereOfOrderRow,
    mapOrderRow,
    rows,
    // Without this, a surviving placeholder (categoryName "" never matches
    // a real sheet row's key) gets flagged as a stale "missing row" and
    // soft-deleted by the very next sync cycle — regardless of whether the
    // real order has synced in yet. If the real data takes longer than one
    // sync cycle to appear (confirmed in production: 2 days), the carry-
    // forward loop below finds nothing (isActive already false) and the
    // real row silently gets sendStatus/sentAt etc. reset to null. Excluding
    // placeholders from this diff's "existing rows" snapshot makes them
    // invisible to the soft-delete pass — they only ever get removed by
    // this function's own delete-and-carry-forward above, once the real
    // order actually arrives.
    { isPlaceholder: false }
  );

  for (const placeholder of placeholders) {
    const data = Object.fromEntries(PLACEHOLDER_CARRY_FORWARD_FIELDS.map((field) => [field, placeholder[field]]));
    await prisma.order.updateMany({ where: { shopeeOrderId: placeholder.shopeeOrderId, isActive: true }, data });
  }

  // The return row may have synced in before its order line existed.
  await markBuyerCancelledReturnsNotNeeded();

  return result;
}

export function applyDeliveredOrdersPayload(rows: IncomingRow[]) {
  return applyTabPayload(
    "delivered_orders",
    prisma.deliveredOrder as unknown as TabDelegate,
    ["shopeeOrderId", "categoryName"],
    keyOfExistingOrderRow,
    keyOfOrderRow,
    whereOfOrderRow,
    mapDeliveredOrderRow,
    rows
  );
}

function applyCancellationTabPayload(tab: SyncTab, type: CancellationType, rows: IncomingRow[]) {
  return applyTabPayload(
    tab,
    prisma.cancellation as unknown as TabDelegate,
    ["shopeeOrderId", "type"],
    keyOfExistingCancellationRow,
    keyOfCancellationRow(type),
    whereOfCancellationRow(type),
    mapCancellationRow(type),
    // One stored row per (order, type): rows of the same order are merged first.
    collapseRowsByOrder(rows),
    { type },
    // (order, type) is unique, soft-deleted rows included: an order that leaves the sheet and
    // comes back is switched on again rather than inserted a second time.
    { revive: true }
  );
}

export function applyCancelledPayload(rows: IncomingRow[]) {
  return splitsDeliveryFailedFromCancelled(currentShopSlug())
    ? applySplitCancelledPayload(rows)
    : applyCancellationTabPayload("cancelled", CancellationType.cancelled, rows);
}

function orderIdOfCancellationRow(row: IncomingRow): string {
  return String(getByHeader(row.data, "Mã đơn hàng") ?? "").trim();
}

// A shop whose one cancellation tab (5.1) also lists the orders Shopee cancelled after a failed
// delivery: those orders become "delivery_failed" rows and the rest stay "cancelled", the same
// two types a shop with a 4.2 tab gets from its two tabs. An order counts as a delivery failure
// when any of its lines says so.
export async function applySplitCancelledPayload(rows: IncomingRow[]): Promise<ApplyResult> {
  const failedOrderIds = new Set(rows.filter(isDeliveryFailedCancellation).map(orderIdOfCancellationRow));
  const failedRows = rows.filter((row) => failedOrderIds.has(orderIdOfCancellationRow(row)));
  const otherRows = rows.filter((row) => !failedOrderIds.has(orderIdOfCancellationRow(row)));

  await retypeCancelledAsDeliveryFailed([...failedOrderIds]);

  const cancelled = await applyCancellationTabPayload("cancelled", CancellationType.cancelled, otherRows);
  const deliveryFailed = await applyCancellationTabPayload("delivery_failed", CancellationType.delivery_failed, failedRows);
  return {
    inserted: cancelled.inserted + deliveryFailed.inserted,
    updated: cancelled.updated + deliveryFailed.updated,
    softDeleted: cancelled.softDeleted + deliveryFailed.softDeleted,
    rowErrors: [...cancelled.rowErrors, ...deliveryFailed.rowErrors],
  };
}

// Orders stored as "cancelled" before this split existed (or before their reason said so)
// change type in place, so what staff typed on them and the "already warned" mark stay.
// An order that already has a delivery_failed row, live or soft-deleted, is left alone: the
// pair (order, type) is unique, and the stale cancelled row is then dropped by the sync.
async function retypeCancelledAsDeliveryFailed(orderIds: string[]): Promise<void> {
  if (orderIds.length === 0) return;
  const taken = await prisma.cancellation.findMany({
    where: { shopeeOrderId: { in: orderIds }, type: CancellationType.delivery_failed },
    select: { shopeeOrderId: true },
  });
  const free = orderIds.filter((id) => !taken.some((row) => row.shopeeOrderId === id));
  if (free.length === 0) return;
  await prisma.cancellation.updateMany({
    where: { shopeeOrderId: { in: free }, type: CancellationType.cancelled, isActive: true },
    data: { type: CancellationType.delivery_failed },
  });
}

export function applyDeliveryFailedPayload(rows: IncomingRow[]) {
  return applyCancellationTabPayload("delivery_failed", CancellationType.delivery_failed, rows);
}

export async function applyReturnedRefundedPayload(rows: IncomingRow[]) {
  const result = await applyCancellationTabPayload("returned_refunded", CancellationType.returned_refunded, rows);
  // A return the buyer withdrew needs no receipt — see lib/cancellation/buyerCancelledReturn.ts.
  await markBuyerCancelledReturnsNotNeeded();
  return result;
}

export function applyProductsPayload(rows: IncomingRow[]) {
  return applyTabPayload(
    "products",
    prisma.product as unknown as TabDelegate,
    ["sku"],
    keyOfExistingProductRow,
    keyOfProductRow,
    whereOfProductRow,
    mapProductRow,
    rows,
    {},
    // The Report gets Mã Kiot, the price to collect and the payment match from these rows.
    { revive: true, refuseMassDelete: true }
  );
}

export interface SkuPricingResult {
  // SKUs now holding the sheet's values, including the `unchanged` ones.
  updated: number;
  // Of `updated`, those that already held exactly these values (nothing written).
  unchanged: number;
  skipped: number;
  rowErrors: RowError[];
}

// Comes from a *different* workbook ("MII dữ liệu đối soát Luân up" →
// "THÔNG TIN HÀNG HOÁ"), Luân's own SKU→price reference sheet — not Shopee's.
// Deliberately NOT the insert/update/soft-delete diff pattern: this sync only
// ever patches kiot_code/collect_price onto a Product row that already exists
// from the Shopee-side products sync. A SKU with no matching Product is
// skipped, not created — this sheet doesn't carry enough fields (no
// import_price) to originate a Product row on its own.
export async function applySkuPricingPayload(rows: IncomingRow[]): Promise<SkuPricingResult> {
  let updated = 0;
  let unchanged = 0;
  let skipped = 0;
  const rowErrors: RowError[] = [];

  const skuOf = (row: IncomingRow) => String(getByHeader(row.data, "MÃ PHÂN LOẠI (SKU)") ?? "");
  // A SKU listed twice ends up holding the last row's values, so only that row counts as a price.
  const lastRowOfSku = new Map(rows.map((row) => [skuOf(row), row]));
  const historyBySku = await loadPriceHistory();
  // The prices as they were before this delivery wrote anything.
  const priceBefore = new Map(
    (await prisma.product.findMany({ select: { sku: true, collectPrice: true } })).map((p) => [p.sku, p.collectPrice])
  );
  const today = vnDateText(new Date());

  for (const row of rows) {
    const sku = skuOf(row);
    if (!sku) {
      skipped += 1;
      continue;
    }

    try {
      const existing = await prisma.product.findUnique({ where: { sku } });
      if (!existing) {
        skipped += 1;
        continue;
      }

      const kiotCode = getString(row.data, "MÃ KIOT");
      const collectPrice = getInt(row.data, "GIÁ CẦN THU VỀ");

      // Before the product is overwritten: a SKU without history starts from the price it had.
      if (collectPrice !== null && lastRowOfSku.get(sku) === row) {
        const stored = historyBySku.get(sku) ?? [];
        const before = priceBefore.get(sku) ?? null;
        const known =
          stored.length === 0 && before !== null ? [{ effectiveFrom: BASE_DATE, collectPrice: before, sheetDate: "" }] : stored;
        const sheetDate = sheetDateText(getByHeader(row.data, "THỜI GIAN ÁP DỤNG"));
        await savePriceHistory(sku, stored, recordPrice(known, { price: collectPrice, sheetDate, today }));
      }

      // The whole sheet arrives with every sync: a SKU already stored like this is neither
      // written nor logged.
      if (existing.kiotCode === kiotCode && existing.collectPrice === collectPrice) {
        unchanged += 1;
      } else {
        const updatedProduct = await prisma.product.update({ where: { sku }, data: { kiotCode, collectPrice } });
        await prisma.syncLog.create({
          data: {
            sourceTab: "sku_pricing",
            sheetRowIndex: row.rowIndex,
            changeType: "update",
            oldValue: toJsonSafe(existing),
            newValue: toJsonSafe(updatedProduct),
          },
        });
      }
      updated += 1;
    } catch (error) {
      rowErrors.push({ identifier: String(row.rowIndex), error: error instanceof Error ? error.message : String(error) });
    }
  }

  // Only a delivery the app could use counts: a renamed tab sends an empty list.
  if (updated > 0) await recordSyncReceipt("sku_pricing", updated);

  return { updated, unchanged, skipped, rowErrors };
}

export interface PaymentResult {
  // Rows whose stored record is now up to date, including the `unchanged` ones.
  upserted: number;
  // Of `upserted`, the rows that were already stored exactly like this (nothing written).
  unchanged: number;
  skipped: number;
  rowErrors: RowError[];
}

// The report gives a line the money of its Kiot code when no line carries the paid SKU's
// variation name (lib/report/matching.ts); the payment date goes to that same line.
async function stampByKiotCode(shopeeOrderId: string, kiotCode: string, paidAt: Date) {
  const [lines, products] = await Promise.all([
    prisma.order.findMany({ where: { shopeeOrderId, isActive: true } }),
    prisma.product.findMany({ where: { isActive: true } }),
  ]);
  const match = productMatcher(products);
  const same = lines.filter((line) => match(line).kiotCode === kiotCode);
  if (same.length === 1) await prisma.order.update({ where: { id: same[0].id }, data: { paidAt } });
}

// Comes from a third, separate Drive file — a weekly Shopee settlement
// report, view-only access. Keyed by (shopeeOrderId, sku) — the Apps Script
// sums "Giá trị còn lại" per (order, sku) pair across every weekly tab
// before sending, NOT per order alone: a multi-line order has one payment
// row per product line (same "sku" as the Report page's "SKU" column), and
// summing every line into one order-level total would compare a single
// line's amountDue against the whole order's amountPaid. Upsert-only
// (create or update), never soft-deleted — an (order, sku) pair missing
// from one sync cycle's payload should not erase its previously-synced
// payment.
//
// The sheet has no per-row "payment date" column — confirmed with the user
// to use the END date of the weekly tab's date-range name instead (Apps
// Script sends it as "Ngày thanh toán"). When present, this also patches
// Order.paidAt (the Report page's manually-editable "Ngày thanh toán"
// field) for whichever order line this sku belongs to, found by joining
// through Product.categoryName — same override pattern as cancel_receipt,
// still editable by hand afterward.
export async function applyPaymentPayload(rows: IncomingRow[]): Promise<PaymentResult> {
  let upserted = 0;
  let unchanged = 0;
  let skipped = 0;
  const rowErrors: RowError[] = [];

  for (const row of rows) {
    const shopeeOrderId = String(getByHeader(row.data, "Mã đơn hàng") ?? "");
    const sku = String(getByHeader(row.data, "Mã sản phẩm") ?? "");
    const amount = getInt(row.data, "Giá trị còn lại");
    if (!shopeeOrderId || !sku || amount === null) {
      skipped += 1;
      continue;
    }

    const paidAt = getDate(row.data, "Ngày thanh toán");
    const key = { shopeeOrderId_sku: { shopeeOrderId, sku } };
    try {
      const before = await prisma.paymentRecord.findUnique({ where: key });
      // The sheet is synced every few minutes with every payment row each time: a row that is
      // the same as the stored one is neither written nor logged (it was ~450 000 log rows a day).
      if (before && before.amount === amount && before.rawRowHash === row.hash) {
        unchanged += 1;
      } else {
        const after = await prisma.paymentRecord.upsert({
          where: key,
          create: { shopeeOrderId, sku, amount, rawRowHash: row.hash },
          update: { amount, rawRowHash: row.hash },
        });
        await prisma.syncLog.create({
          data: {
            sourceTab: "payment",
            sheetRowIndex: row.rowIndex,
            changeType: before ? "update" : "insert",
            oldValue: before ? toJsonSafe(before) : undefined,
            newValue: toJsonSafe(after),
          },
        });
      }
      upserted += 1;

      if (paidAt !== null) {
        const product = await prisma.product.findUnique({ where: { sku } });
        if (product?.categoryName) {
          const stamped = await prisma.order.updateMany({
            where: { shopeeOrderId, categoryName: product.categoryName },
            data: { paidAt },
          });
          if (stamped.count === 0 && product.kiotCode) await stampByKiotCode(shopeeOrderId, product.kiotCode, paidAt);
        }
      }
    } catch (error) {
      rowErrors.push({ identifier: `${shopeeOrderId}/${sku}`, error: error instanceof Error ? error.message : String(error) });
    }
  }

  return { upserted, unchanged, skipped, rowErrors };
}

export interface PaymentBatchResult {
  lineCount: number;
  rowErrors: RowError[];
}

// One payload per weekly tab in the payment settlement file. Unlike
// applyPaymentPayload's cross-week aggregate, this keeps the raw per-line
// rows (Mã sản phẩm, Giá bán, Phí dịch vụ...) so the Reconciliation page can
// browse a given week's orders in detail. Full replace per batch — delete
// every existing line for this weekLabel, then recreate from the payload —
// matching the "payload is the complete current state" convention used
// elsewhere, just scoped to one batch instead of one whole tab.
export async function applyPaymentBatchPayload(weekLabel: string, rows: IncomingRow[]): Promise<PaymentBatchResult> {
  const batch = await prisma.paymentBatch.upsert({
    where: { weekLabel },
    create: { weekLabel },
    update: { syncedAt: new Date() },
  });

  const rowErrors: RowError[] = [];
  const lines: Prisma.PaymentBatchLineCreateManyInput[] = [];

  for (const row of rows) {
    const shopeeOrderId = String(getByHeader(row.data, "Mã đơn hàng") ?? "");
    const netAmount = getInt(row.data, "Giá trị còn lại");
    if (!shopeeOrderId || netAmount === null) {
      rowErrors.push({ identifier: String(row.rowIndex), error: "missing order id or amount" });
      continue;
    }

    lines.push({
      batchId: batch.id,
      shopeeOrderId,
      sku: getString(row.data, "Mã sản phẩm"),
      productName: getString(row.data, "Tên hàng hóa"),
      quantity: getInt(row.data, "Số lượng"),
      sellPrice: getInt(row.data, "Giá bán"),
      serviceFee: getInt(row.data, "Phí dịch vụ"),
      taxDeduction: getInt(row.data, "Khấu trừ thuế"),
      netAmount,
      sheetRowIndex: row.rowIndex,
      rawRowHash: row.hash,
    });
  }

  await prisma.$transaction([
    prisma.paymentBatchLine.deleteMany({ where: { batchId: batch.id } }),
    prisma.paymentBatchLine.createMany({ data: lines }),
  ]);

  return { lineCount: lines.length, rowErrors };
}

export interface CancelReceiptResult {
  updated: number;
  unchanged: number;
  skipped: number;
  ambiguous: number;
  rowErrors: RowError[];
}

const CANCEL_RECEIPT_STATUS_MAP: Record<string, CancelReceiptStatus> = {
  "ĐÃ NHẬN ĐỦ": "received_full",
  // The sheet's actual data-validation dropdown turned out to store the
  // shorter "ĐÃ NHẬN" (confirmed against real filled-in rows), not the
  // "ĐÃ NHẬN ĐỦ" the instructional note in row 3 describes — accept both.
  "ĐÃ NHẬN": "received_full",
  "CHƯA NHẬN": "not_received",
  "NHẬN THIẾU": "received_partial",
};

// From "MII dữ liệu đối soát Luân up" → "ĐƠN HUỶ" (same workbook as
// sku_pricing) — Luân's manual tracking of returned/cancelled goods
// actually arriving back at her warehouse. Column A is pre-filled with a
// running calendar of dates as a template; a row only represents a real
// event once column B (Mã vận đơn) is filled in, so rows with no tracking
// code are skipped rather than treated as errors.
//
// The sheet's only key is trackingCode, but each real order has exactly one
// trackingCode, so before applying anything we resolve trackingCode ->
// shopeeOrderId against Order and check BOTH fields from then on: the
// update's where-clause is scoped to {trackingCode, shopeeOrderId} (not
// trackingCode alone), and CancelReceiptSyncState remembers shopeeOrderId
// alongside the row hash — so a tracking code reassigned to a different
// order later forces a re-apply even if the sheet text didn't change. If a
// trackingCode currently resolves to more than one distinct shopeeOrderId
// (the 1-order-1-tracking-code assumption broke — carrier code reuse, a
// data entry mistake, or a genuine resend), refuse to guess and report it
// as ambiguous rather than stamping data onto the wrong order.
// updateMany (not update) is still deliberate: one tracking code covers
// every product line of a multi-line order, and all of them get the same
// values.
//
// The Apps Script resends every filled-in row on every ~30min cycle (no
// diffing on its end), so CancelReceiptSyncState skips rows whose content
// (and resolved order) hasn't changed — otherwise an unchanged sheet row
// would silently overwrite a manual edit Luân made in RowEditor since the
// last real sheet change.
//
// % hỏng convention: treated as a whole-number percent (5 = 5%), same as
// the manual RowEditor input — unverified against real data, since this
// sheet tab had no filled rows yet when this was written.
export async function applyCancelReceiptPayload(rows: IncomingRow[]): Promise<CancelReceiptResult> {
  let updated = 0;
  let unchanged = 0;
  let skipped = 0;
  let ambiguous = 0;
  const rowErrors: RowError[] = [];

  for (const row of rows) {
    const trackingCode = getString(row.data, "Mã vận đơn");
    if (!trackingCode) {
      skipped += 1;
      continue;
    }

    try {
      const matches = await prisma.order.findMany({
        where: { trackingCode, isActive: true },
        select: { shopeeOrderId: true },
        distinct: ["shopeeOrderId"],
      });

      if (matches.length === 0) {
        // No order has synced in under this tracking code yet — leave no
        // state so the next cycle retries instead of blackholing it.
        skipped += 1;
        continue;
      }

      if (matches.length > 1) {
        ambiguous += 1;
        rowErrors.push({
          identifier: trackingCode,
          error: `trackingCode khớp ${matches.length} đơn khác nhau (${matches.map((m) => m.shopeeOrderId).join(", ")}) — bỏ qua, cần kiểm tra thủ công`,
        });
        continue;
      }

      const shopeeOrderId = matches[0].shopeeOrderId;

      const syncState = await prisma.cancelReceiptSyncState.findUnique({ where: { trackingCode } });
      if (syncState?.rawRowHash === row.hash && syncState.shopeeOrderId === shopeeOrderId) {
        unchanged += 1;
        continue;
      }

      const cancelReceivedAt = getDate(row.data, "Ngày nhận đơn huỷ");
      const defectPercent = getInt(row.data, "Tỷ lệ % hỏng");
      const defectRate = defectPercent === null ? null : defectPercent / 100;
      const statusRaw = getString(row.data, "Trạng thái nhận đơn huỷ");
      const cancelReceiptStatus = statusRaw ? (CANCEL_RECEIPT_STATUS_MAP[statusRaw.trim().toUpperCase()] ?? null) : null;

      const result = await prisma.order.updateMany({
        where: { trackingCode, shopeeOrderId },
        data: {
          ...(cancelReceivedAt !== null ? { cancelReceivedAt } : {}),
          ...(defectRate !== null ? { defectRate } : {}),
          ...(cancelReceiptStatus !== null ? { cancelReceiptStatus } : {}),
        },
      });

      await prisma.cancelReceiptSyncState.upsert({
        where: { trackingCode },
        create: { trackingCode, shopeeOrderId, rawRowHash: row.hash },
        update: { shopeeOrderId, rawRowHash: row.hash },
      });
      updated += result.count;
    } catch (error) {
      rowErrors.push({ identifier: trackingCode, error: error instanceof Error ? error.message : String(error) });
    }
  }

  return { updated, unchanged, skipped, ambiguous, rowErrors };
}

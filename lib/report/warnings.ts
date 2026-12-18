import { prisma } from "@/lib/db";
import { findUnattachedPayments, type ReportPaymentInput } from "@/lib/report/matching";

// One shop's price script runs every 30 minutes, the other's once a day.
const PRICE_SYNC_OVERDUE_MS = 26 * 60 * 60 * 1000;

export async function loadPriceSyncStatus(now = new Date()): Promise<{ receivedAt: Date | null; overdue: boolean }> {
  const receipt = await prisma.syncReceipt.findUnique({ where: { tab: "sku_pricing" } });
  const receivedAt = receipt?.receivedAt ?? null;
  return { receivedAt, overdue: !receivedAt || now.getTime() - receivedAt.getTime() > PRICE_SYNC_OVERDUE_MS };
}

export async function loadUnattachedPayments(): Promise<ReportPaymentInput[]> {
  const [lines, products, payments] = await Promise.all([
    prisma.order.findMany({
      where: { isActive: true },
      select: { shopeeOrderId: true, productName: true, categoryName: true, lineQuantity: true, orderQuantity: true },
    }),
    prisma.product.findMany({
      where: { isActive: true },
      select: { productName: true, categoryName: true, sku: true, kiotCode: true, collectPrice: true },
    }),
    prisma.paymentRecord.findMany({ select: { shopeeOrderId: true, sku: true, amount: true }, orderBy: { id: "desc" } }),
  ]);
  return findUnattachedPayments(lines, products, payments);
}

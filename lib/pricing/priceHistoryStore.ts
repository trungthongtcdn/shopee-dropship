import { prisma } from "@/lib/db";
import type { PricePoint } from "@/lib/pricing/priceHistory";

export async function loadPriceHistory(): Promise<Map<string, PricePoint[]>> {
  const rows = await prisma.priceHistory.findMany({
    select: { sku: true, effectiveFrom: true, collectPrice: true, sheetDate: true },
  });
  const bySku = new Map<string, PricePoint[]>();
  for (const { sku, ...point } of rows) bySku.set(sku, [...(bySku.get(sku) ?? []), point]);
  return bySku;
}

// Writes the difference between what is stored for a SKU and what it should be.
export async function savePriceHistory(sku: string, stored: PricePoint[], next: PricePoint[]): Promise<void> {
  const before = new Map(stored.map((point) => [point.effectiveFrom, point]));
  const dates = new Set(next.map((point) => point.effectiveFrom));
  const gone = stored.filter((point) => !dates.has(point.effectiveFrom)).map((point) => point.effectiveFrom);
  const changed = next.filter((point) => {
    const old = before.get(point.effectiveFrom);
    return !old || old.collectPrice !== point.collectPrice || old.sheetDate !== point.sheetDate;
  });
  if (gone.length === 0 && changed.length === 0) return;

  await prisma.$transaction([
    prisma.priceHistory.deleteMany({ where: { sku, effectiveFrom: { in: gone } } }),
    ...changed.map((point) =>
      prisma.priceHistory.upsert({
        where: { sku_effectiveFrom: { sku, effectiveFrom: point.effectiveFrom } },
        create: { sku, ...point },
        update: { collectPrice: point.collectPrice, sheetDate: point.sheetDate },
      })
    ),
  ]);
}

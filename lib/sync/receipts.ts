import { prisma } from "@/lib/db";

export async function recordSyncReceipt(tab: string, rowCount: number): Promise<void> {
  const data = { receivedAt: new Date(), rowCount };
  await prisma.syncReceipt.upsert({ where: { tab }, create: { tab, ...data }, update: data });
}

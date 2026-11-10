import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/db";

// The migration that turns the old "matched" (order lines) of the logs already written into a count
// of orders — run here as the SQL file itself, against the test database.
const MIGRATION = readFileSync(path.join(process.cwd(), "prisma/migrations/20261109000000_recount_confirmation_logs/migration.sql"), "utf8");

function line(shopeeOrderId: string, categoryName: string, sheetRowIndex: number) {
  return prisma.order.create({ data: { shopeeOrderId, categoryName, status: "x", rawRowHash: `${shopeeOrderId}${categoryName}`, sheetRowIndex } });
}

describe("recount of confirmation logs", () => {
  beforeEach(async () => {
    await prisma.zaloConfirmationLog.deleteMany();
    await prisma.order.deleteMany();
  });

  it("makes matched_count the number of the file's orders that exist, not the number of their lines", async () => {
    await line("A", "1", 1);
    await line("A", "2", 2);
    await line("A", "3", 3);
    await line("B", "1", 4);
    const over = await prisma.zaloConfirmationLog.create({ data: { threadId: "t", pdfUrl: "u1", orderIds: ["A", "B"], matchedCount: 4 } });
    const missing = await prisma.zaloConfirmationLog.create({ data: { threadId: "t", pdfUrl: "u2", orderIds: ["A", "GONE"], matchedCount: 3 } });
    const empty = await prisma.zaloConfirmationLog.create({ data: { threadId: "t", pdfUrl: "u3", orderIds: [], matchedCount: 5 } });

    await prisma.$executeRawUnsafe(MIGRATION);

    const counts = async (id: number) => (await prisma.zaloConfirmationLog.findUniqueOrThrow({ where: { id } })).matchedCount;
    expect(await counts(over.id)).toBe(2);
    expect(await counts(missing.id)).toBe(1);
    expect(await counts(empty.id)).toBe(0);
  });

  it("leaves a log whose order list is not a list alone", async () => {
    const odd = await prisma.zaloConfirmationLog.create({ data: { threadId: "t", pdfUrl: "u4", orderIds: { not: "a list" }, matchedCount: 7 } });

    await prisma.$executeRawUnsafe(MIGRATION);

    expect((await prisma.zaloConfirmationLog.findUniqueOrThrow({ where: { id: odd.id } })).matchedCount).toBe(7);
  });
});

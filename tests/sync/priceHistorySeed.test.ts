import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/db";

// The migration that introduces price history fills it from what the database already knows:
// today's prices and the price changes still in the sync log. The statements after the marker
// are that fill, run here against made-up data.
const migration = readFileSync(
  path.resolve(__dirname, "../../prisma/migrations/20261215000000_price_history/migration.sql"),
  "utf8"
);
const seedStatements = migration
  .slice(migration.indexOf("-- Seed"))
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n")
  .split(";")
  .map((statement) => statement.trim())
  .filter((statement) => statement.includes("price_history"));

async function product(sku: string, collectPrice: number | null) {
  await prisma.product.create({
    data: { sku, productName: sku, importPrice: 1, collectPrice, rawRowHash: "seed", sheetRowIndex: 2 },
  });
}

async function change(sku: string, from: number | null, to: number, at: string) {
  await prisma.syncLog.create({
    data: {
      sourceTab: "sku_pricing",
      sheetRowIndex: 2,
      changeType: "update",
      oldValue: { sku, collectPrice: from },
      newValue: { sku, collectPrice: to },
      syncedAt: new Date(at),
    },
  });
}

async function historyOf(sku: string) {
  const rows = await prisma.priceHistory.findMany({ where: { sku }, orderBy: { effectiveFrom: "asc" } });
  return rows.map((row) => [row.effectiveFrom, row.collectPrice]);
}

async function clear() {
  await prisma.priceHistory.deleteMany();
  await prisma.syncLog.deleteMany();
  await prisma.product.deleteMany();
}

describe("price history migration", () => {
  beforeEach(clear);
  afterAll(async () => {
    await clear();
    await prisma.$disconnect();
  });

  async function seed() {
    for (const statement of seedStatements) await prisma.$executeRawUnsafe(statement);
  }

  it("gives a SKU that never changed one price covering all orders, and skips one without a price", async () => {
    await product("same", 100);
    await product("none", null);

    await seed();

    expect(await historyOf("same")).toEqual([["2000-01-01", 100]]);
    expect(await historyOf("none")).toEqual([]);
  });

  it("dates each change by the Vietnamese day, keeping the price before the first one", async () => {
    await product("up", 130);
    await change("up", 100, 120, "2026-11-11T02:00:00Z");
    await change("up", 120, 130, "2026-12-19T18:00:00Z"); // 20/12 in Vietnam

    await seed();

    expect(await historyOf("up")).toEqual([
      ["2000-01-01", 100],
      ["2026-11-11", 120],
      ["2026-12-20", 130],
    ]);
  });

  it("keeps only where a day ended: a value that lasted minutes is not a price", async () => {
    await product("flap", 150);
    await change("flap", null, 120, "2026-11-11T01:00:00Z");
    await change("flap", 120, 150, "2026-11-11T02:00:00Z");
    await product("back", 100);
    await change("back", 100, 70, "2026-11-11T01:00:00Z");
    await change("back", 70, 100, "2026-11-11T02:00:00Z");

    await seed();

    expect(await historyOf("flap")).toEqual([["2000-01-01", 150]]);
    expect(await historyOf("back")).toEqual([["2000-01-01", 100]]);
  });
});

describe("price history correction of 15/12", () => {
  const statements = readFileSync(
    path.resolve(__dirname, "../../prisma/migrations/20261215010000_price_history_dates/migration.sql"),
    "utf8"
  )
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter(Boolean);

  async function history(sku: string, ...points: [string, number][]) {
    for (const [effectiveFrom, collectPrice] of points) {
      await prisma.priceHistory.create({ data: { sku, effectiveFrom, collectPrice } });
    }
  }

  beforeEach(clear);
  afterAll(clear);

  it("dates the changes seen on 15/12 by when MII started paying them", async () => {
    await history("seventy", ["2000-01-01", 19929], ["2026-12-15", 28470]);
    await history("small", ["2000-01-01", 73320], ["2026-12-15", 76537]);
    await history("between", ["2000-01-01", 100], ["2026-11-11", 90], ["2026-12-15", 110]);
    await history("other", ["2000-01-01", 100], ["2026-12-16", 110]);

    for (const statement of statements) await prisma.$executeRawUnsafe(statement);

    expect(await historyOf("seventy")).toEqual([["2000-01-01", 19929], ["2026-11-25", 28470]]);
    expect(await historyOf("small")).toEqual([["2000-01-01", 73320], ["2026-11-03", 76537]]);
    expect(await historyOf("between")).toEqual([["2000-01-01", 100], ["2026-11-03", 110]]);
    expect(await historyOf("other")).toEqual([["2000-01-01", 100], ["2026-12-16", 110]]);
  });
});

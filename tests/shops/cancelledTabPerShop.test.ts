import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { prisma } from "@/lib/db";
import { runWithShop } from "@/lib/shops/context";
import { applyCancelledPayload } from "@/lib/sync/apply";
import type { IncomingRow } from "@/lib/sync/types";
import { createTestShop, dropTestShop } from "../helpers/testShop";

// The cancelled tab means different things in the two workbooks: shop 2's 5.1 also carries
// the delivery failures, shop 1's 4.1 does not (those have their own tab, 4.2).

const rows: IncomingRow[] = [
  {
    rowIndex: 3,
    hash: "a",
    data: { "Mã đơn hàng": "SP-FAIL", "Lý do hủy": "Tự động hủy bởi hệ thống Shopee  lí do là: Giao hàng thất bại", "Mã vận đơn": "SPX1" },
  },
  {
    rowIndex: 4,
    hash: "b",
    data: { "Mã đơn hàng": "SP-BUYER", "Lý do hủy": "Hủy bởi người mua  lí do là: Thay đổi đơn hàng", "Mã vận đơn": "SPX2" },
  },
];

function typesIn(slug: string) {
  return runWithShop(slug, async () => {
    const stored = await prisma.cancellation.findMany({ where: { isActive: true }, orderBy: { shopeeOrderId: "asc" } });
    return stored.map((row) => `${row.shopeeOrderId}:${row.type}`);
  });
}

describe("the cancelled tab, per shop", () => {
  beforeAll(async () => {
    await createTestShop("shop_2");
  }, 60000);

  afterAll(async () => {
    await runWithShop("shop_1", () => prisma.syncLog.deleteMany());
    await runWithShop("shop_1", () => prisma.cancellation.deleteMany());
    await dropTestShop("shop_2");
  });

  beforeEach(async () => {
    await runWithShop("shop_1", () => prisma.syncLog.deleteMany());
    await runWithShop("shop_1", () => prisma.cancellation.deleteMany());
    await runWithShop("shop_2", () => prisma.cancellation.deleteMany());
  });

  it("shop 2 files a delivery failure as delivery_failed", async () => {
    await runWithShop("shop_2", () => applyCancelledPayload(rows));

    expect(await typesIn("shop_2")).toEqual(["SP-BUYER:cancelled", "SP-FAIL:delivery_failed"]);
  });

  it("shop 1 keeps every row of its 4.1 tab as cancelled", async () => {
    await runWithShop("shop_1", () => applyCancelledPayload(rows));

    expect(await typesIn("shop_1")).toEqual(["SP-BUYER:cancelled", "SP-FAIL:cancelled"]);
  });
});

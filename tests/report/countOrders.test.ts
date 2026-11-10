import { describe, it, expect } from "vitest";
import { countOrders } from "@/lib/report/buildReport";

describe("countOrders", () => {
  it("counts an order once however many SKU lines it has", () => {
    const rows = [{ shopeeOrderId: "A" }, { shopeeOrderId: "A" }, { shopeeOrderId: "A" }, { shopeeOrderId: "B" }, { shopeeOrderId: "C" }, { shopeeOrderId: "C" }];
    expect(rows).toHaveLength(6);
    expect(countOrders(rows)).toBe(3);
  });

  it("is zero for no rows and equals the row count when no order has two lines", () => {
    expect(countOrders([])).toBe(0);
    expect(countOrders([{ shopeeOrderId: "A" }, { shopeeOrderId: "B" }])).toBe(2);
  });
});

import { describe, it, expect } from "vitest";
import {
  assignPayments,
  findMissingLinePayments,
  findUnattachedPayments,
  lineKey,
  productMatcher,
  type ReportProductInput,
} from "@/lib/report/matching";

const products: ReportProductInput[] = [
  { productName: "Piston chống xoay", categoryName: "D100", sku: "336051145727", kiotCode: "TyHoi_D100", collectPrice: 50000 },
  { productName: "Piston chống xoay", categoryName: "D120", sku: "336051145728", kiotCode: "TyHoi_D120", collectPrice: 55000 },
];

const line = (categoryName: string, shopeeOrderId = "260622QKJSW25H") => ({
  shopeeOrderId,
  productName: "Piston chống xoay",
  categoryName,
});

describe("variation names the order list writes differently from the product list", () => {
  it("finds the D100 product for a line named `1 Piston D100..`", () => {
    const { product, kiotCode } = productMatcher(products)(line("1 Piston D100.."));

    expect(product?.sku).toBe("336051145727");
    expect(kiotCode).toBe("TyHoi_D100");
  });

  it("ignores case and surrounding spaces in the name", () => {
    const { product } = productMatcher(products)(line("  1 piston d100.. "));

    expect(product?.sku).toBe("336051145727");
  });

  it("still finds a plain D100 line and leaves other names without a product", () => {
    const match = productMatcher(products);

    expect(match(line("D100")).product?.sku).toBe("336051145727");
    expect(match(line("1 Piston D999..")).product).toBeUndefined();
  });

  it("gives the money paid under the D100 SKU to that line, so it is not reported as unattached", () => {
    const lines = [line("1 Piston D100..")];
    const payments = [{ shopeeOrderId: "260622QKJSW25H", sku: "336051145727", amount: 56649 }];

    const { amountByLine } = assignPayments(lines, products, payments);

    expect(amountByLine.get(lineKey(lines[0]))).toBe(56649);
    expect(findUnattachedPayments(lines, products, payments)).toEqual([]);
  });
});

// Shopee shipped more items than the order list has lines for: a multi-SKU order the sheet wrote
// as a single row. The money of the missing line arrives under a SKU none of the lines has.
describe("money for a line the order list is missing", () => {
  const sized = (categoryName: string, lineQuantity: number, orderQuantity: number | null, shopeeOrderId = "SP1") => ({
    ...line(categoryName, shopeeOrderId),
    lineQuantity,
    orderQuantity,
  });
  const paid = (sku: string, amount: number | null, shopeeOrderId = "SP1") => ({ shopeeOrderId, sku, amount });

  it("is a missing line, carrying its product and the quantity still unaccounted for", () => {
    const lines = [sized("D100", 1, 3)];
    const payments = [paid("336051145727", 50000), paid("336051145728", 110000)];

    expect(findMissingLinePayments(lines, products, payments)).toEqual([
      { shopeeOrderId: "SP1", sku: "336051145728", amount: 110000, product: products[1], quantity: 2 },
    ]);
    expect(findUnattachedPayments(lines, products, payments)).toEqual([]);
  });

  it("stays unattached when the lines already add up to the items Shopee shipped", () => {
    const lines = [sized("D100", 1, 1)];
    const payments = [paid("336051145727", 50000), paid("336051145728", 110000)];

    expect(findMissingLinePayments(lines, products, payments)).toEqual([]);
    expect(findUnattachedPayments(lines, products, payments)).toEqual([paid("336051145728", 110000)]);
  });

  it("stays unattached when Shopee's item count is not known", () => {
    const lines = [sized("D100", 1, null)];
    const payments = [paid("336051145728", 110000)];

    expect(findMissingLinePayments(lines, products, payments)).toEqual([]);
    expect(findUnattachedPayments(lines, products, payments)).toEqual(payments);
  });

  it("does not know the quantity of each when two SKUs are missing", () => {
    const lines = [sized("D100", 1, 6)];
    const payments = [paid("336051145727", 50000), paid("336051145728", 110000), paid("OTHER", 9000)];

    const missing = findMissingLinePayments(lines, products, payments);

    expect(missing.map((m) => [m.sku, m.quantity])).toEqual([
      ["336051145728", null],
      ["OTHER", null],
    ]);
    expect(missing[1].product).toBeUndefined();
  });

  it("counts a line without a quantity as one item and sums the lines of an order", () => {
    const lines = [{ ...sized("D100", 2, 4) }, { ...sized("D120", 1, 4), lineQuantity: null }];
    const payments = [paid("336051145727", 1), paid("336051145728", 1), paid("OTHER", 9000)];

    expect(findMissingLinePayments(lines, products, payments).map((m) => [m.sku, m.quantity])).toEqual([["OTHER", 1]]);
  });

  it("ignores zero money and the doubled `<product id>_<variation id>` entries, as the warning does", () => {
    const lines = [sized("D100", 1, 3)];
    const payments = [paid("OTHER", 0), paid("999_OTHER2", 5), paid("OTHER2", 5)];

    expect(findMissingLinePayments(lines, products, payments).map((m) => m.sku)).toEqual(["OTHER2"]);
  });
});

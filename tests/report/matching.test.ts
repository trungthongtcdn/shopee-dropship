import { describe, it, expect } from "vitest";
import { assignPayments, findUnattachedPayments, lineKey, productMatcher, type ReportProductInput } from "@/lib/report/matching";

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

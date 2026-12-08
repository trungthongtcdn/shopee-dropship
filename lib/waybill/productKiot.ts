import { prisma } from "@/lib/db";
import type { WaybillItem, WaybillPage } from "./items";

// The labels this site reads usually carry no table of the order's lines with the seller's SKUs
// (see orderInfo.ts), and without a SKU nothing can be looked up in the price sheet. What a label
// always prints is the product's name and its variation ("Phân loại hàng"), and the product list
// the sync keeps (the Product table) gives each variation its Mã Kiot — the way the report finds
// the Mã Kiot of an order line. So an item with no SKU is given the Mã Kiot of its product
// (written like a SKU: "HopMuc12A+TrongMuc12A*2"), and the price sheet is then asked about that
// Kiot code. (The product list's own "sku" is the Shopee variation id, not the seller SKU the price
// sheet is keyed by, so it is of no use there.)

export interface ProductRef {
  sku: string;
  productName: string;
  categoryName: string | null;
  kiotCode: string | null;
  isActive: boolean;
}

export interface FilledKiotCodes {
  pages: WaybillPage[];
  // "name [variation]" of the items no product with a Mã Kiot was found for.
  unmatched: string[];
  // … and of those where products with different Mã Kiot fit and the name did not settle which.
  ambiguous: string[];
}

// The label wraps its lines by pixel width, in the middle of words as well as at spaces, and the
// space the wrap lands on is lost or doubled: texts are compared with no whitespace at all (like
// the grouping of identical orders does), and with no case.
const compareKey = (text: string) => text.normalize("NFC").toLowerCase().replace(/\s+/g, "");

const labelOf = (item: WaybillItem) => (item.variant.trim() === "" ? item.name : `${item.name} [${item.variant}]`);

// A label's product name can be cut short or wrapped; it is the product's when one holds the other.
const sameName = (a: string, b: string) => {
  const [x, y] = [compareKey(a), compareKey(b)];
  return x !== "" && y !== "" && (x === y || x.includes(y) || y.includes(x));
};

const distinctCodes = (products: readonly ProductRef[]) => [...new Set(products.map((product) => (product.kiotCode ?? "").trim()))];

export function fillKiotCodes(pages: readonly WaybillPage[], products: readonly ProductRef[]): FilledKiotCodes {
  // Only products that have a Mã Kiot can give one.
  const usable = products.filter((product) => (product.kiotCode ?? "").trim() !== "");
  const byVariant = new Map<string, ProductRef[]>();
  const withoutVariant: ProductRef[] = [];
  for (const product of usable) {
    const key = compareKey(product.categoryName ?? "");
    if (key === "") withoutVariant.push(product);
    else byVariant.set(key, [...(byVariant.get(key) ?? []), product]);
  }

  const unmatched = new Set<string>();
  const ambiguous = new Set<string>();

  // The products still in the list win; the ones the sync dropped are used only when no other
  // product fits (a sheet that lost its rows must not take the Mã Kiot away from the files).
  const preferActive = (candidates: ProductRef[]) => {
    const active = candidates.filter((product) => product.isActive);
    return active.length > 0 ? active : candidates;
  };

  const codeOf = (item: WaybillItem): string | null => {
    const variantKey = compareKey(item.variant);
    const all = variantKey === "" ? withoutVariant.filter((product) => sameName(product.productName, item.name)) : (byVariant.get(variantKey) ?? []);
    const candidates = preferActive(all);
    let codes = distinctCodes(candidates);
    if (codes.length > 1) codes = distinctCodes(preferActive(candidates.filter((product) => sameName(product.productName, item.name))));
    if (codes.length === 1) return codes[0];
    (all.length === 0 ? unmatched : ambiguous).add(labelOf(item));
    return null;
  };

  const filled = pages.map((page) => ({
    ...page,
    items: page.items.map((item) => {
      if (item.sku || item.kiotCode) return item;
      const kiotCode = codeOf(item);
      return kiotCode ? { ...item, kiotCode } : item;
    }),
  }));
  return { pages: filled, unmatched: [...unmatched], ambiguous: [...ambiguous] };
}

// The same with the products of the shop the code runs for — the dropped ones included, see above.
export async function fillKiotCodesFromProducts(pages: readonly WaybillPage[]): Promise<FilledKiotCodes> {
  if (!pages.some((page) => page.items.some((item) => !item.sku && !item.kiotCode))) return { pages: [...pages], unmatched: [], ambiguous: [] };
  const products = await prisma.product.findMany({ select: { sku: true, productName: true, categoryName: true, kiotCode: true, isActive: true } });
  return fillKiotCodes(pages, products);
}

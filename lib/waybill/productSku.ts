import { prisma } from "@/lib/db";
import type { WaybillItem, WaybillPage } from "./items";

// The labels this site reads usually carry no table of the order's lines with the seller's SKUs
// (see orderInfo.ts), and without a SKU nothing can be looked up in the price sheet: no Mã Kiot,
// no Kho Kiot, no kho gửi. What a label always prints is the product's name and its variation
// ("Phân loại hàng"), and the product list the sync keeps (the Product table, one row per SKU
// with its variation name) says which SKU that is — the same way the report finds the Kiot code
// of an order line. So an item with no SKU is given the SKU of its product, and the price sheet
// takes it from there.

export interface ProductRef {
  sku: string;
  productName: string;
  categoryName: string | null;
}

export interface FilledSkus {
  pages: WaybillPage[];
  // "name [variation]" of the items no product was found for.
  unmatched: string[];
  // … and of those where several products fit and the name did not settle which.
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

const distinctSkus = (products: readonly ProductRef[]) => [...new Set(products.map((product) => product.sku))];

export function fillSkus(pages: readonly WaybillPage[], products: readonly ProductRef[]): FilledSkus {
  const byVariant = new Map<string, ProductRef[]>();
  const withoutVariant: ProductRef[] = [];
  for (const product of products) {
    const key = compareKey(product.categoryName ?? "");
    if (key === "") withoutVariant.push(product);
    else byVariant.set(key, [...(byVariant.get(key) ?? []), product]);
  }

  const unmatched = new Set<string>();
  const ambiguous = new Set<string>();

  const skuOf = (item: WaybillItem): string | null => {
    const variantKey = compareKey(item.variant);
    const candidates = variantKey === "" ? withoutVariant.filter((product) => sameName(product.productName, item.name)) : (byVariant.get(variantKey) ?? []);
    let skus = distinctSkus(candidates);
    if (skus.length > 1) skus = distinctSkus(candidates.filter((product) => sameName(product.productName, item.name)));
    if (skus.length === 1) return skus[0];
    (candidates.length === 0 ? unmatched : ambiguous).add(labelOf(item));
    return null;
  };

  const filled = pages.map((page) => ({
    ...page,
    items: page.items.map((item) => {
      if (item.sku) return item;
      const sku = skuOf(item);
      return sku ? { ...item, sku } : item;
    }),
  }));
  return { pages: filled, unmatched: [...unmatched], ambiguous: [...ambiguous] };
}

// The same with the active products of the shop the code runs for.
export async function fillSkusFromProducts(pages: readonly WaybillPage[]): Promise<FilledSkus> {
  if (!pages.some((page) => page.items.some((item) => !item.sku))) return { pages: [...pages], unmatched: [], ambiguous: [] };
  const products = await prisma.product.findMany({ where: { isActive: true }, select: { sku: true, productName: true, categoryName: true } });
  return fillSkus(pages, products);
}

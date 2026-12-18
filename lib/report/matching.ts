// Which product an order line is, and which money is its own. Shared by the report and the
// warning about money that reached no line.

export interface LineInput {
  shopeeOrderId: string;
  productName: string | null;
  categoryName: string | null;
}

export interface ReportProductInput {
  productName?: string | null;
  categoryName: string | null;
  sku: string;
  kiotCode: string | null;
  collectPrice: number | null;
}

export interface ReportPaymentInput {
  shopeeOrderId: string;
  sku: string;
  amount: number | null;
}

export interface LineProduct {
  product: ReportProductInput | undefined;
  kiotCode: string | null;
}

function normalizeName(value: string) {
  return value.trim().toLowerCase();
}

function listingKey(productName: string, categoryName: string) {
  return `${normalizeName(productName)}::${normalizeName(categoryName)}`;
}

// Variation names the order list writes differently from the product list: normalized name in the
// order list -> normalized name in the product list. Shopee shows these Furni orders' D100
// piston as "1 Piston D100.." while the product list calls the variation "D100".
const CATEGORY_ALIASES = new Map([["1 piston d100..", "d100"]]);

function canonicalCategory(categoryName: string) {
  const name = normalizeName(categoryName);
  return CATEGORY_ALIASES.get(name) ?? name;
}

export function productMatcher(products: ReportProductInput[]): (line: LineInput) => LineProduct {
  const named = products.filter((product) => product.categoryName);
  const byCategory = new Map(named.map((product) => [normalizeName(product.categoryName!), product]));
  // Two listings may use the same variation name, so the product name is tried with it first;
  // the variation name alone covers a listing renamed since the product list was filled in.
  const byListing = new Map(
    named.filter((product) => product.productName).map((product) => [listingKey(product.productName!, product.categoryName!), product])
  );
  // A variation name stands for one Kiot code even across listings.
  const codesByCategory = new Map<string, Set<string>>();
  for (const product of named) {
    if (!product.kiotCode) continue;
    const key = normalizeName(product.categoryName!);
    codesByCategory.set(key, (codesByCategory.get(key) ?? new Set()).add(product.kiotCode));
  }

  return (line) => {
    if (!line.categoryName) return { product: undefined, kiotCode: null };
    const category = canonicalCategory(line.categoryName);
    const product = byListing.get(listingKey(line.productName ?? "", category)) ?? byCategory.get(category);
    const codes = codesByCategory.get(category);
    return { product, kiotCode: product?.kiotCode ?? (codes?.size === 1 ? [...codes][0] : null) };
  };
}

export function lineKey(line: LineInput) {
  return `${line.shopeeOrderId}::${line.categoryName ?? ""}`;
}

const paymentKey = (shopeeOrderId: string, sku: string) => `${shopeeOrderId}::${sku}`;

// The money of each order line. A payment is recorded per (order, SKU). A line takes the one under
// its own SKU; failing that, those of the same Kiot code, unless another line of the order could
// claim them too. `lines` must hold every line of the orders concerned.
export function assignPayments(lines: LineInput[], products: ReportProductInput[], payments: ReportPaymentInput[]) {
  const match = productMatcher(products);
  const codeOfSku = new Map(products.map((product) => [product.sku, product.kiotCode]));
  const amountByKey = new Map(payments.map((p) => [paymentKey(p.shopeeOrderId, p.sku), p.amount]));
  const paymentsByOrder = new Map<string, ReportPaymentInput[]>();
  for (const payment of payments) {
    paymentsByOrder.set(payment.shopeeOrderId, [...(paymentsByOrder.get(payment.shopeeOrderId) ?? []), payment]);
  }
  const linesByOrder = new Map<string, LineInput[]>();
  for (const line of lines) linesByOrder.set(line.shopeeOrderId, [...(linesByOrder.get(line.shopeeOrderId) ?? []), line]);

  const amountByLine = new Map<string, number | null>();
  const unattached: ReportPaymentInput[] = [];

  for (const [shopeeOrderId, orderLines] of linesByOrder) {
    const matched = orderLines.map((line) => ({ line, ...match(line) }));
    const taken = new Set<string>();

    for (const { line, product } of matched) {
      if (product && amountByKey.has(paymentKey(shopeeOrderId, product.sku))) {
        amountByLine.set(lineKey(line), amountByKey.get(paymentKey(shopeeOrderId, product.sku)) ?? null);
        taken.add(product.sku);
      }
    }

    const rest = (paymentsByOrder.get(shopeeOrderId) ?? []).filter((payment) => !taken.has(payment.sku));
    for (const { line, kiotCode } of matched) {
      if (amountByLine.has(lineKey(line)) || !kiotCode) continue;
      if (matched.filter((other) => other.kiotCode === kiotCode).length !== 1) continue;
      const same = rest.filter((payment) => codeOfSku.get(payment.sku) === kiotCode && payment.amount !== null);
      if (same.length === 0) continue;
      amountByLine.set(lineKey(line), same.reduce((sum, payment) => sum + payment.amount!, 0));
      for (const payment of same) taken.add(payment.sku);
    }

    unattached.push(...(paymentsByOrder.get(shopeeOrderId) ?? []).filter((payment) => !taken.has(payment.sku)));
  }

  return { amountByLine, unattached };
}

// Money received for an order the app holds that none of its lines takes.
export function findUnattachedPayments(
  lines: LineInput[],
  products: ReportProductInput[],
  payments: ReportPaymentInput[]
): ReportPaymentInput[] {
  const recorded = new Set(payments.map((p) => paymentKey(p.shopeeOrderId, p.sku)));
  return assignPayments(lines, products, payments).unattached.filter((payment) => {
    if (payment.amount === 0) return false;
    // The settlement file also lists some lines a second time as "<product id>_<variation id>".
    const variation = payment.sku.split("_")[1];
    return !variation || !recorded.has(paymentKey(payment.shopeeOrderId, variation));
  });
}

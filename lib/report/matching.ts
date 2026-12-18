// Which product an order line is, and which money is its own. Shared by the report and the
// warning about money that reached no line.

export interface LineInput {
  shopeeOrderId: string;
  productName: string | null;
  categoryName: string | null;
  // This line's quantity, and the number of items Shopee shipped in the whole order (the same on
  // every line of it). Only needed to tell when the order list is missing a line.
  lineQuantity?: number | null;
  orderQuantity?: number | null;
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

const paymentKeyOf = (payment: ReportPaymentInput) => paymentKey(payment.shopeeOrderId, payment.sku);

// Money received for an order the app holds that none of its lines takes.
function unexplainedPayments(lines: LineInput[], products: ReportProductInput[], payments: ReportPaymentInput[]) {
  const recorded = new Set(payments.map(paymentKeyOf));
  return assignPayments(lines, products, payments).unattached.filter((payment) => {
    if (payment.amount === 0) return false;
    // The settlement file also lists some lines a second time as "<product id>_<variation id>".
    const variation = payment.sku.split("_")[1];
    return !variation || !recorded.has(paymentKey(payment.shopeeOrderId, variation));
  });
}

// Items Shopee shipped that no line of the order list accounts for, per order. A line without a
// quantity counts as one item, as in the report.
function missingItemsByOrder(lines: LineInput[]) {
  const shipped = new Map<string, number>();
  const listed = new Map<string, number>();
  for (const line of lines) {
    if (line.orderQuantity != null) shipped.set(line.shopeeOrderId, Math.max(shipped.get(line.shopeeOrderId) ?? 0, line.orderQuantity));
    listed.set(line.shopeeOrderId, (listed.get(line.shopeeOrderId) ?? 0) + (line.lineQuantity ?? 1));
  }
  const missing = new Map<string, number>();
  for (const [shopeeOrderId, total] of shipped) {
    const gap = total - (listed.get(shopeeOrderId) ?? 0);
    if (gap > 0) missing.set(shopeeOrderId, gap);
  }
  return missing;
}

export interface MissingLinePayment extends ReportPaymentInput {
  product: ReportProductInput | undefined;
  // How many items the line has: all those the order list lacks if this is the only missing SKU
  // of the order, otherwise unknown.
  quantity: number | null;
}

// Money under a SKU none of the order's lines has, on an order whose lines add up to fewer items
// than Shopee shipped: the order list is missing that line (a multi-SKU order written as one row).
export function findMissingLinePayments(
  lines: LineInput[],
  products: ReportProductInput[],
  payments: ReportPaymentInput[]
): MissingLinePayment[] {
  const missingItems = missingItemsByOrder(lines);
  const candidates = unexplainedPayments(lines, products, payments).filter((payment) => missingItems.has(payment.shopeeOrderId));
  const perOrder = new Map<string, number>();
  for (const payment of candidates) perOrder.set(payment.shopeeOrderId, (perOrder.get(payment.shopeeOrderId) ?? 0) + 1);
  const productBySku = new Map(products.map((product) => [product.sku, product]));

  return candidates.map((payment) => ({
    ...payment,
    product: productBySku.get(payment.sku),
    quantity: perOrder.get(payment.shopeeOrderId) === 1 ? missingItems.get(payment.shopeeOrderId)! : null,
  }));
}

// Money received for an order the app holds that neither a line takes nor a missing line explains.
export function findUnattachedPayments(
  lines: LineInput[],
  products: ReportProductInput[],
  payments: ReportPaymentInput[]
): ReportPaymentInput[] {
  const missing = new Set(findMissingLinePayments(lines, products, payments).map(paymentKeyOf));
  return unexplainedPayments(lines, products, payments).filter((payment) => !missing.has(paymentKeyOf(payment)));
}

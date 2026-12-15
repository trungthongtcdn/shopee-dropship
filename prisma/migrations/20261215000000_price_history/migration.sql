-- CreateTable
CREATE TABLE "price_history" (
    "id" SERIAL NOT NULL,
    "sku" TEXT NOT NULL,
    "effective_from" TEXT NOT NULL,
    "collect_price" DOUBLE PRECISION NOT NULL,
    "sheet_date" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "price_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sync_receipts" (
    "tab" TEXT NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL,
    "row_count" INTEGER NOT NULL,

    CONSTRAINT "sync_receipts_pkey" PRIMARY KEY ("tab")
);

-- CreateIndex
CREATE UNIQUE INDEX "price_history_sku_effective_from_key" ON "price_history"("sku", "effective_from");

-- Seed
-- Orders are priced by their date from now on, so the history starts with what the database
-- already knows: today's prices and the price changes still in the sync log. A day counts for
-- where it ended (a value that lasted minutes is not a price), the price before the first
-- change covers every older order, and a SKU that never changed has only that one.

-- Seed: the price before the first recorded change, or the only price
INSERT INTO "price_history" ("sku", "effective_from", "collect_price")
SELECT p."sku", '2000-01-01', COALESCE(first_day."before", first_day."after", p."collect_price")
FROM "products" AS p
LEFT JOIN (
  SELECT DISTINCT ON (d."sku") d."sku", d."before", d."after"
  FROM (
    SELECT
      "old_value"->>'sku' AS "sku",
      to_char("synced_at" + interval '7 hours', 'YYYY-MM-DD') AS "day",
      (array_agg(("old_value"->>'collectPrice')::float8 ORDER BY "synced_at", "id"))[1] AS "before",
      (array_agg(("new_value"->>'collectPrice')::float8 ORDER BY "synced_at" DESC, "id" DESC))[1] AS "after"
    FROM "sync_log"
    WHERE "source_tab" = 'sku_pricing'
      AND ("old_value"->>'collectPrice') IS DISTINCT FROM ("new_value"->>'collectPrice')
      AND ("new_value"->>'collectPrice') IS NOT NULL
    GROUP BY 1, 2
  ) AS d
  ORDER BY d."sku", d."day"
) AS first_day ON first_day."sku" = p."sku"
WHERE COALESCE(first_day."before", first_day."after", p."collect_price") IS NOT NULL;

-- Seed: one row for each day a price changed
INSERT INTO "price_history" ("sku", "effective_from", "collect_price")
SELECT d."sku", d."day", d."after"
FROM (
  SELECT
    "old_value"->>'sku' AS "sku",
    to_char("synced_at" + interval '7 hours', 'YYYY-MM-DD') AS "day",
    (array_agg(("new_value"->>'collectPrice')::float8 ORDER BY "synced_at" DESC, "id" DESC))[1] AS "after"
  FROM "sync_log"
  WHERE "source_tab" = 'sku_pricing'
    AND ("old_value"->>'collectPrice') IS DISTINCT FROM ("new_value"->>'collectPrice')
    AND ("new_value"->>'collectPrice') IS NOT NULL
  GROUP BY 1, 2
) AS d
WHERE EXISTS (SELECT 1 FROM "price_history" AS h WHERE h."sku" = d."sku");

-- Seed: drop the days that ended on the price already in force
DELETE FROM "price_history" AS h
USING (
  SELECT "id", "collect_price", lag("collect_price") OVER (PARTITION BY "sku" ORDER BY "effective_from") AS "previous"
  FROM "price_history"
) AS x
WHERE h."id" = x."id" AND x."previous" = x."collect_price";

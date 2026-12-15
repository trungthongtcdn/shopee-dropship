-- One-off correction. The second shop's price sheet was brought up to date on 15/12, weeks after
-- MII had started paying the new prices, so dating those changes 15/12 would call correct
-- payments wrong. The dates come from the payments: prices that had been 70% of the new one
-- changed around 25/11, the others on 03/11. A date written later in the sheet's
-- "THỜI GIAN ÁP DỤNG" column moves a change as usual.

DELETE FROM "price_history" AS h
WHERE h."effective_from" >= '2026-11-03' AND h."effective_from" < '2026-12-15'
  AND EXISTS (SELECT 1 FROM "price_history" AS late WHERE late."sku" = h."sku" AND late."effective_from" = '2026-12-15');

UPDATE "price_history" AS late
SET "effective_from" = CASE
  WHEN abs((
    SELECT earlier."collect_price" FROM "price_history" AS earlier
    WHERE earlier."sku" = late."sku" AND earlier."effective_from" < late."effective_from"
    ORDER BY earlier."effective_from" DESC LIMIT 1
  ) / late."collect_price" - 0.7) < 0.01 THEN '2026-11-25'
  ELSE '2026-11-03'
END
WHERE late."effective_from" = '2026-12-15';

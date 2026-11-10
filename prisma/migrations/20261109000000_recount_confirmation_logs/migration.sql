-- A confirmation's "matched" used to count order LINES: an order with two SKUs counted twice, so a
-- log could say it matched more orders than its file held. It is now a count of ORDERS. Recount the
-- logs already written as the number of orders in each file that exist in the orders table.
UPDATE "zalo_confirmation_logs" AS l
SET "matched_count" = (
  SELECT COUNT(DISTINCT o."shopee_order_id")
  FROM "orders" AS o
  WHERE o."shopee_order_id" IN (SELECT jsonb_array_elements_text(l."order_ids"))
)
WHERE jsonb_typeof(l."order_ids") = 'array';

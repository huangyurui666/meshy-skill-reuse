-- Optional 30-day paid-order rate, including users who did not click. An existing payer
-- can make a new purchase, so this is NOT a first-ever conversion rate.
WITH users AS (
  SELECT a.user_id, a.variant, coalesce(sum(p.net_cents),0) AS paid
  FROM allocations a LEFT JOIN personal_orders p ON p.user_id=a.user_id
      AND p.paid_at>=a.entered AND p.paid_at<a.entered+30*86400
  WHERE a.experiment='dsh_skill_card_v2' AND a.entered+30*86400<=:as_of
  GROUP BY a.user_id, a.variant
)
SELECT variant, count(*) AS enrolled, avg(paid>0) AS paid_30d, avg(paid) AS mean_net_cents
FROM users GROUP BY variant ORDER BY variant;

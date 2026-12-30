-- B is an independent organization experiment. No click, UTM, actor or payer filter.
-- Aggregate financial postings separately from tasks so multiple creations cannot multiply sales.
WITH orgs AS (
  SELECT a.*,
    EXISTS(SELECT 1 FROM creations c WHERE c.org_id=a.org_id AND c.user_id<>a.initial_user
      AND c.completed_at>=a.entered AND c.completed_at<a.entered+28*86400) AS second_creator
  FROM org_trial a WHERE a.entered+90*86400<=:as_of
), amounts AS (
  SELECT o.org_id, o.variant, o.second_creator,
    sum(CASE WHEN l.kind='first' THEN l.cents ELSE 0 END) AS first_cents,
    sum(CASE WHEN l.kind='seats' THEN l.cents ELSE 0 END) AS seats_cents,
    sum(CASE WHEN l.kind='credits' THEN l.cents ELSE 0 END) AS credits_cents,
    coalesce(sum(l.cents),0) AS contribution_cents
  FROM orgs o LEFT JOIN ledger l ON l.org_id=o.org_id
      AND l.at>=o.entered AND l.at<o.entered+90*86400
  GROUP BY o.org_id,o.variant,o.second_creator
)
SELECT variant, count(*) AS orgs, avg(second_creator) AS second_28d,
       sum(first_cents) AS first_cents, sum(seats_cents) AS seats_cents,
       sum(credits_cents) AS credits_cents, avg(contribution_cents) AS mean_90d_cents
FROM amounts GROUP BY variant ORDER BY variant;

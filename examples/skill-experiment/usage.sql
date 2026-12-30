-- Bind :as_of to the data watermark. Compare all assigned users with 14 complete UTC days.
-- The original day is excluded from repeat creates, included for entry impressions & clicks.
WITH cohort AS (
  SELECT *, (entered / 86400 + 1) * 86400 AS next_day
  FROM allocations WHERE experiment='dsh_skill_card_v1'
), users AS (
  SELECT a.*,
    EXISTS(SELECT 1 FROM signals s WHERE s.experiment=a.experiment AND s.user_id=a.user_id
      AND s.event='skill_shown' AND s.at>=a.entered AND s.at<a.next_day+14*86400) shown,
    EXISTS(SELECT 1 FROM signals s WHERE s.experiment=a.experiment AND s.user_id=a.user_id
      AND s.event='skill_clicked' AND s.at>=a.entered AND s.at<a.next_day+14*86400) clicked,
    EXISTS(SELECT 1 FROM creations c WHERE c.user_id=a.user_id
      AND c.completed_at>=a.next_day AND c.completed_at<a.next_day+14*86400) repeated
  FROM cohort a WHERE a.next_day+14*86400<=:as_of
)
SELECT variant, count(*) AS enrolled, sum(shown) AS exposed, sum(clicked) AS clicked,
       1.0*sum(clicked)/nullif(sum(shown),0) AS ctr, avg(repeated) AS repeat_14d
FROM users GROUP BY variant ORDER BY variant;

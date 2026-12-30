-- SQLite. Bind :as_of to a complete UTC watermark (Unix seconds).
-- Compare every assigned account over [entry, entry + 14 days), including zeros.
WITH cohort AS (
  SELECT *, entered+14*86400 AS cutoff FROM allocations
  WHERE experiment='dsh_skill_card_v3' AND entered+14*86400<=:as_of
), events AS (
  SELECT a.user_id,
    max(s.event='skill_shown') AS shown,
    max(s.event='skill_clicked') AS clicked,
    max(s.event='skill_install_requested') AS install_attempt,
    max(s.event='skill_installed') AS installed,
    max(s.event='skill_discovered') AS discovered,
    max(s.event='skill_download_requested') AS requested,
    max(s.event='skill_download_requested' AND EXISTS (
      SELECT 1 FROM signals v WHERE v.experiment=s.experiment AND v.user_id=s.user_id
        AND v.region=s.region AND v.task_id=s.task_id AND v.event='skill_shown'
        AND v.at>=a.entered AND v.at<=s.at
    )) AS requested_after_view
  FROM cohort a JOIN signals s ON a.experiment=s.experiment AND a.user_id=s.user_id
    AND s.at>=a.entered AND s.at<a.cutoff
  GROUP BY a.user_id
), per_skill AS (
  -- creations already excludes failures, retries and refinements. Include all
  -- channels, even tasks with no Skill, but never the original enrollment task.
  SELECT a.user_id, r.skill_id, count(*) AS tasks
  FROM cohort a JOIN creations c ON c.user_id=a.user_id
    AND c.completed_at>=a.entered AND c.completed_at<a.cutoff
    AND NOT (c.region=a.entry_region AND c.task_id=a.entry_task)
  LEFT JOIN skill_runs r ON r.region=c.region AND r.task_id=c.task_id
  GROUP BY a.user_id,r.skill_id
), activity AS (
  SELECT user_id, sum(tasks) AS tasks,
    max(skill_id IS NOT NULL AND tasks>=2) AS reused
  FROM per_skill GROUP BY user_id
)
SELECT a.variant, count(*) AS enrolled,
  sum(coalesce(e.shown,0)) AS exposed, sum(coalesce(e.clicked,0)) AS clicked,
  1.0*sum(e.clicked)/nullif(sum(e.shown),0) AS ctr,
  avg(coalesce(e.install_attempt,0)) AS install_request_rate,
  avg(coalesce(e.installed,0)) AS install_rate,
  avg(coalesce(e.discovered,0)) AS discovery_rate,
  avg(coalesce(e.requested,0)) AS download_request_rate,
  1.0*sum(e.requested_after_view)/nullif(sum(e.shown),0) AS download_after_exposure,
  avg(coalesce(u.reused,0)) AS skill_reuse_rate,
  avg(coalesce(u.tasks,0)) AS mean_successful_creations,
  avg(coalesce(u.tasks,0)>0) AS repeat_14d
FROM cohort a LEFT JOIN events e ON e.user_id=a.user_id
LEFT JOIN activity u ON u.user_id=a.user_id
GROUP BY a.variant ORDER BY a.variant;

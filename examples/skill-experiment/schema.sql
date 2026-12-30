-- Synthetic SQLite contract. Tables and IDs here are illustrative, not Meshy production names.
-- Times are UTC Unix seconds. A trusted service maps a verified principal and task to user_id.
CREATE TABLE identities(region TEXT, subject TEXT, user_id TEXT NOT NULL, PRIMARY KEY(region,subject));
-- Source is a prefiltered view of successful, independent 3D creates. Exclude retries and refinements.
CREATE TABLE creations(region TEXT, task_id TEXT, user_id TEXT NOT NULL, org_id TEXT,
  completed_at INTEGER NOT NULL, eligible INTEGER DEFAULT 0, PRIMARY KEY(region,task_id));
CREATE TABLE allocations(experiment TEXT, user_id TEXT, variant TEXT NOT NULL CHECK(variant IN ('control','treatment')),
  entered INTEGER NOT NULL, entry_region TEXT NOT NULL, entry_task TEXT NOT NULL, PRIMARY KEY(experiment,user_id));
-- The trusted runtime resolves a project Skill to a stable, opaque ID. A task
-- can be attributed to one Skill at most. Never infer execution from a download.
CREATE TABLE skill_runs(region TEXT NOT NULL, task_id TEXT NOT NULL, skill_id TEXT NOT NULL,
  PRIMARY KEY(region,task_id), FOREIGN KEY(region,task_id) REFERENCES creations(region,task_id));
CREATE INDEX creations_by_account ON creations(user_id,completed_at);
-- Store one occurrence per account/task/event even if the client remounts or resends.
CREATE TABLE signals(experiment TEXT, user_id TEXT, region TEXT, task_id TEXT, event TEXT, at INTEGER NOT NULL,
  PRIMARY KEY(experiment,user_id,region,task_id,event));
-- Separate org trial. Freeze eligible orgs, arm and original creator BEFORE showing team features.
-- For this example each org had exactly one successful creator in the prior 28 days.
CREATE TABLE org_trial(org_id TEXT PRIMARY KEY, initial_user TEXT NOT NULL, variant TEXT NOT NULL, entered INTEGER NOT NULL);
-- One row per non-overlapping financial posting. Use a trusted crosswalk for verified individual
-- subscription displacement. Refunds, displacement, losses and variable cost are signed negatives.
CREATE TABLE ledger(posting_id TEXT PRIMARY KEY, org_id TEXT NOT NULL, payer_id TEXT,
  at INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN
  ('first','seats','credits','other','displaced','refund','cost')), cents INTEGER NOT NULL);
-- Personal orders only. Net captured amount after refunds as of the report watermark.
-- Exclude team orders, renewals, free trials and duplicate payment attempts from this view.
CREATE TABLE personal_orders(order_id TEXT PRIMARY KEY, user_id TEXT NOT NULL,
  paid_at INTEGER NOT NULL, net_cents INTEGER NOT NULL);

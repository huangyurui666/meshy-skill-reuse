// Reference only: run inside a trusted service, after authentication, consent and cohort checks.
// Never expose this callback as a public handler accepting a client-supplied subject.
import { randomInt } from 'node:crypto'
export function makeCollector(db, { now = () => Math.floor(Date.now()/1000), draw = () => randomInt(2) } = {}) {
  return ({ experiment, region, subject, taskId, event }) => {
    const row = db.prepare(`SELECT i.user_id FROM identities i JOIN creations t
      ON i.region=t.region AND i.user_id=t.user_id
      WHERE i.region=? AND i.subject=? AND t.task_id=? AND t.eligible=1 AND t.completed_at<=?`)
      .get(region, subject, taskId, now())
    if (!row) return null
    const user = row.user_id
    const at = now()
    const find = () => db.prepare('SELECT variant FROM allocations WHERE experiment=? AND user_id=?').get(experiment, user)
    db.exec('BEGIN IMMEDIATE')
    try {
      let arm = find()?.variant
      if (!arm && event === 'skill_eligible') {
        arm = draw() ? 'treatment' : 'control'
        db.prepare('INSERT INTO allocations VALUES(?,?,?,?,?,?)').run(experiment, user, arm, at, region, taskId)
      }
      const seen = name => db.prepare('SELECT 1 FROM signals WHERE experiment=? AND user_id=? AND region=? AND task_id=? AND event=?')
        .get(experiment, user, region, taskId, name)
      const add = name => db.prepare('INSERT INTO signals VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING')
        .run(experiment, user, region, taskId, name, at)
      if (event === 'skill_eligible') add(event)
      else if (arm && ['skill_download_requested','skill_install_requested','skill_installed','skill_discovered'].includes(event) && seen('skill_eligible')) add(event)
      else if (arm === 'treatment' && seen('skill_eligible') && ['skill_shown','skill_clicked'].includes(event)) {
        // A click proves the button was seen even if its earlier impression was dropped.
        if (event === 'skill_clicked') add('skill_shown')
        add(event)
      } else arm = null
      db.exec('COMMIT')
      return arm
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
}

// Server-side adapter, NOT a client event. Call only after the host confirms
// which project Skill ran and the canonical creation has succeeded. The ID
// comes from the trusted Skill registry, never a prompt, file name or path.
export function recordSkillRun(db, { region, subject, taskId, skillId }) {
  if (typeof skillId !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(skillId)) return false
  const saved = db.prepare(`
    INSERT INTO skill_runs(region, task_id, skill_id)
    SELECT c.region, c.task_id, ? FROM creations c
    JOIN identities i ON i.region=c.region AND i.user_id=c.user_id
    WHERE c.region=? AND c.task_id=? AND i.subject=?
    ON CONFLICT(region,task_id) DO NOTHING
  `).run(skillId, region, taskId, subject)
  return saved.changes === 1
}

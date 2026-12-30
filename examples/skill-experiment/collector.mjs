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
        db.prepare('INSERT INTO allocations VALUES(?,?,?,?)').run(experiment, user, arm, at)
      }
      const seen = name => db.prepare('SELECT 1 FROM signals WHERE experiment=? AND user_id=? AND region=? AND task_id=? AND event=?')
        .get(experiment, user, region, taskId, name)
      const add = name => db.prepare('INSERT INTO signals VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING')
        .run(experiment, user, region, taskId, name, at)
      if (event === 'skill_eligible') add(event)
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

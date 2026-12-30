// 独立的可行性验证。只接收插件宿主核验过的生成结果，不直接接收浏览器上报。
// 运行环境 Node.js 24。单机 SQLite 模拟跨会话持久化，不连接 Meshy。
import { DatabaseSync } from 'node:sqlite'

export function openTrigger(path) {
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS uses (
      account TEXT, skill TEXT, creation TEXT, task TEXT,
      PRIMARY KEY(account, creation), UNIQUE(account, task)
    );
    CREATE INDEX IF NOT EXISTS by_skill ON uses(account, skill);
    CREATE TABLE IF NOT EXISTS offers (
      account TEXT, skill TEXT, task TEXT, claimed INTEGER DEFAULT 0,
      PRIMARY KEY(account, skill)
    );`)
  const add = db.prepare('INSERT OR IGNORE INTO uses VALUES (?,?,?,?)')
  const count = db.prepare('SELECT COUNT(*) AS n FROM uses WHERE account=? AND skill=?')
  const offer = db.prepare('INSERT OR IGNORE INTO offers(account,skill,task) VALUES (?,?,?)')
  const claim = db.prepare('UPDATE offers SET claimed=1 WHERE account=? AND skill=? AND task=? AND claimed=0')
  const ok = (...ids) => ids.every(s => typeof s === 'string' && s.trim().length > 0)
  return {
    // account 含站点和账号。creation 是用户确认的一次生成请求，重试和子任务沿用同一值。
    // verified 表示调用前已核验规范与实际参数，且已核对账号和任务归属。
    record({account, skill, creation, task, verified, status, kind}) {
      if (verified !== true || kind !== 'create_model' || status !== 'SUCCEEDED'
        || !ok(account, skill, creation, task)) return false
      db.exec('BEGIN IMMEDIATE')
      try {
        const fresh = add.run(account, skill, creation, task).changes === 1
        const due = fresh && count.get(account, skill).n === 2
          && offer.run(account, skill, task).changes === 1
        db.exec('COMMIT')
        return due
      } catch (e) { db.exec('ROLLBACK'); throw e }
    },
    // 仅供当前任务的实时结果卡领取。领取不是曝光，真实渲染需另记。
    claim({account, skill, task, live}) {
      return live === true && ok(account, skill, task) && claim.run(account,skill,task).changes === 1
    },
    close() { db.close() }
  }
}

// Host boundary for the result-card experiment. No network collector is enabled by default.
import { createHmac, randomBytes } from 'node:crypto'
import { TASK_ID } from './tasks.js'

export const experiment = 'dsh_skill_card_v2'
const names = new Set(['skill_eligible', 'skill_shown', 'skill_clicked', 'skill_download_requested'])
const reply = (variant, status = 200) => Response.json({ variant }, {
  status, headers: { 'cache-control': 'no-store' },
})

// Only the host resolves identity. A browser cannot choose the account, group or timestamp.
// An integrated collector must verify task ownership and eligibility against trusted records.
export function createSkillRoute({ identity, collect }) {
  return async request => {
    if (!collect) return reply('off')
    if (request.method !== 'POST' || !/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) return reply(null, 400)
    const body = await request.json().catch(() => null)
    if (!body || Object.keys(body).length !== 2 || !names.has(body.event)
      || typeof body.taskId !== 'string' || !TASK_ID.test(body.taskId)) return reply(null, 400)
    const account = identity()
    if (!account?.subject || !['cn', 'global'].includes(account.region)) return reply(null, 403)
    try {
      const group = await collect({
        experiment, region: account.region, subject: account.subject, taskId: body.taskId, event: body.event,
      })
      const current = identity()
      if (current?.subject !== account.subject || current?.region !== account.region) return reply(null, 409)
      return group === 'control' || group === 'treatment' ? reply(group) : reply(null, 403)
    } catch {
      // Never echo collector errors, which might contain private account details.
      return reply(null, 503)
    }
  }
}

// Local diagnostics only. One ephemeral key per host process, no raw identifiers in logs.
// This cannot validate ownership of historical tasks and must never feed production metrics.
export function localSkillCollector(write = row => console.info('[skill-local]', JSON.stringify(row))) {
  const key = randomBytes(32)
  const tag = value => createHmac('sha256', key).update(value).digest('hex')
  const seen = new Set()
  return ({ region, subject, taskId, event }) => {
    const user = tag(JSON.stringify([region, subject]))
    const task = tag(taskId)
    const variant = parseInt(user[0], 16) < 8 ? 'control' : 'treatment'
    const id = user + ':' + task + ':' + event
    if (event !== 'skill_eligible' && !seen.has(user + ':' + task + ':skill_eligible')) return null
    if (variant === 'control' && event !== 'skill_eligible' && event !== 'skill_download_requested') return null
    if (!seen.has(id)) {
      if (seen.size >= 10000) return null
      write({ experiment, user, task, event, variant, at: new Date().toISOString() })
      seen.add(id)
    }
    return variant
  }
}

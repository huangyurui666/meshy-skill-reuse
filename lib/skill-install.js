// Only a live, local Harness session may install. No client-supplied filesystem
// target, command or Markdown. The same template generates preview and file.
import { dirname, isAbsolute, join, normalize, parse, resolve } from 'node:path'
import { homedir } from 'node:os'
import { projectRecipe } from './project-recipe.js'
import { experiment } from './skill-experiment.js'
import { TASK_ID } from './tasks.js'

const reply = (state, status = 200, extra = {}) => Response.json({state, ...extra},
  {status, headers: {'cache-control':'no-store'}})
const keys = (obj, allowed) => Object.keys(obj).every(key => allowed.includes(key))

async function project(service, sessionId) {
  const session = service('sessions')?.get(sessionId)
  const wd = service('workingDirectory')
  const fs = service('fs')
  if (!session || session.header?.id !== sessionId || !fs || !wd || wd.host(session)
    || fs.sandboxMode === 'read-only') return
  const current = wd.get(session)
  if (typeof current !== 'string' || !isAbsolute(current)) return
  const cwd = resolve(current)
  const base = await fs.resolve(cwd)
  if ((await fs.stat(base))?.type !== 'directory') return
  // Mirror dsh-skill-filesystem discovery: nearest Git checkout, otherwise cwd.
  let root = cwd
  for (let dir = cwd; ; dir = dirname(dir)) {
    const marker = await fs.lstat(join(dir,'.git'))
    if (marker) {
      if (!['file','directory'].includes(marker.type)) return
      root = dir
      break
    }
    if (dir === dirname(dir)) break
  }
  if (root === parse(root).root || root === resolve(homedir())) return
  // Do not expand a confined session's grant to its parent checkout.
  if (root !== cwd && fs.sandboxMode === 'workspace-write') return
  const rootTarget = await fs.resolve(root)
  if (normalize(fs.processPath(rootTarget)) !== root) return
  return {fs,session,cwd,root,rootTarget}
}

export function createInstallRoute({service, identity = () => null, collect}) {
  return async request => {
    if (request.method !== 'POST' || !/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')
      || ['cross-site','same-site'].includes(request.headers.get('sec-fetch-site'))) return reply('invalid',400)
    const input = await request.json().catch(() => null)
    if (!input || typeof input.sessionId !== 'string' || !input.sessionId || input.sessionId.length > 256) return reply('invalid',400)
    const {sessionId,taskId,slug,style,flags,locale} = input
    const preview = input.action === 'project'
    if (preview ? !keys(input,['sessionId','action']) :
      (input.action !== 'install' || !keys(input,['sessionId','action','project','taskId','slug','style','flags','locale'])
        || typeof taskId !== 'string' || !TASK_ID.test(taskId))) return reply('invalid',400)
    const recipe = preview ? null : projectRecipe(slug,style,flags,locale)
    if (!preview && !recipe) return reply('invalid',400)
    let wrote = false
    try {
      const ctx = await project(service,sessionId)
      if (!ctx) return reply('unavailable',403)
      const {fs,root,rootTarget,session,cwd} = ctx
      if (preview) return reply('project',200,{project:root,nested:root !== cwd})
      if (input.project !== root) return reply('changed',409)
      // Only allow outcomes from this handler. Never forward paths, text or parameters.
      const account = collect && identity()
      let queue = Promise.resolve()
      const record = event => {
        if (account) queue = queue.then(() => collect({experiment, ...account, taskId, event})).catch(() => {})
      }
      record('skill_install_requested')
      const folder = join(root,'.dsh','skills')
      const dir = join(folder,recipe.name)
      const path = join(dir,'SKILL.md')
      for (const parent of [join(root,'.dsh'),folder,dir]) {
        const stat = await fs.lstat(parent)
        if (stat && stat.type !== 'directory') return reply('unsafe',409)
      }
      if (await fs.lstat(join(folder,recipe.name+'.md'))) return reply('conflict',409)
      const existing = await fs.lstat(path)
      if (existing && existing.type !== 'file') return reply('unsafe',409)
      const target = await fs.resolve(path)
      if (!fs.contains(rootTarget,target) || normalize(fs.processPath(target)) !== path) return reply('unsafe',409)
      if (existing) {
        if (existing.size > 16384 || await fs.readText(target) !== recipe.content) return reply('conflict',409)
      } else {
        const current = await project(service,sessionId)
        if (current?.session !== session || current.root !== root || current.cwd !== cwd) return reply('changed',409)
        await fs.writeText(target,recipe.content,{kind:'createIfAbsent'},request.signal,
          {mode:'workspace-write',workspaceRoot:cwd,sessionId})
        wrote = true
        if (await fs.readText(target) !== recipe.content) return reply('unverified',409)
      }
      record('skill_installed')
      // A fresh lookup verifies project discovery. An already-open agent can
      // keep a separate catalog cache, so never claim current-chat activation.
      try {
        const def = await service('skills')?.get(recipe.name,{cwd,scope:{}})
        if (def?.source === 'project-dsh' && def.path === path && def.invocation?.userInvocable
          && def.content?.trim() === recipe.content.split('---\n').slice(2).join('---\n').trim()) {
          record('skill_discovered')
          return reply('discovered')
        }
      } catch { /* Saved to disk; a new session may discover it later. */ }
      return reply('installed')
    } catch (error) {
      if (wrote) return reply('unverified',409)
      if (['EEXIST','FS_NOT_OBSERVED','FS_STALE_VERSION'].includes(error?.code)) return reply('conflict',409)
      return reply('unavailable',403)
    }
  }
}

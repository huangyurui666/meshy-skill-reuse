// `tool.call.toolview` renderers for the three Meshy tools. A tool's card data arrives in
// `result.meta` (presentation only). A `meshy` run that makes something (a task or saved files)
// gets a result card, kept live from the session's task stream while it runs in the background;
// any other command is one row showing the command and the CLI's JSON envelope.
import { useEffect, useRef, useState } from 'react'
import {
  Button, DisclosureRow, StateDot, TextShimmer, Tooltip, writeClipboard,
  IconCheckOutlineRegular, IconCopyOutlineRegular, IconInspectOutlineRegular,
  IconRightUpOutlineRegular, IconWarningOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { api, useAuthRevision, checkSession, insertPrompt, MeshyGlyph, openStudio, tagged, useTask, useWorkspaceImage } from './common.tsx'
import { NoticeToast, type Notice } from './handoff.tsx'
import { recipeActions, enroll, watchButton, type SkillEvent } from './skill-events.ts'
import { projectRecipe, recipeSettings } from './recipe.ts'
import { detectLocale, type T } from './locales.ts'
import {
  actionPrompt, agoText, cardOf, displayPath, kindOf, phaseOf, titleOf,
  type ActionKind, type InputActions, type MeshyCard, type TaskPhase,
} from './workbench.ts'

export const MESHY_TOOL_NAMES = ['meshy', 'meshy_sign_in', 'meshy_preview_model'] as const

/** Tools whose result is one model or image the card shows (`meshy` decides per run). */
const ASSET_TOOLS: Record<string, 'model' | 'image'> = {
  meshy_preview_model: 'model',
}

type ToolBlockContent = { type: string; text?: string }
type StartedBlock = { callId?: string; argsRaw?: string }
type ResultBlock = {
  kind: string
  callId?: string
  call?: { argsRaw?: string }
  content?: readonly ToolBlockContent[]
  meta?: unknown
  isError?: boolean
  error?: { name?: string; code?: string; message?: string }
}

export type MeshyToolViewProps = {
  phase: 'preparing' | 'start' | 'result'
  callId: string
  toolName: string
  sessionId?: string
  cwd?: string
  block: StartedBlock | ResultBlock
  openFile?: (path: string) => void
  inspect?: () => void
  inputActions?: InputActions
  useInput?: <V>(select: (s: { draft: string; phase: string }) => V) => V
  t: T
}

const noop = (): void => undefined
const REMOTE_FRESH_MS = 60 * 3600_000

function argsOf(argsRaw: string | undefined): { prompt?: string; command?: string; argv?: string[] } {
  if (!argsRaw) return {}
  try {
    const parsed = JSON.parse(argsRaw) as Record<string, unknown>
    const argv = Array.isArray(parsed.args) && parsed.args.every(a => typeof a === 'string') ? parsed.args : []
    const title = typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title : undefined
    return { prompt: title, argv, command: argv.length ? argv.join(' ') : undefined }
  } catch {
    return {}
  }
}

/** The command a `meshy` card ran, without the leading `meshy`. */
function commandOf(card: MeshyCard | null, argsRaw?: string): string {
  const raw = card?.command ?? argsOf(argsRaw).command ?? ''
  return raw.replace(/^meshy\s+/, '')
}

/** The card data of a `meshy` run, as the result card reads it: its last task stands for the run. */
function runCard(card: MeshyCard | null): MeshyCard | null {
  if (!card) return null
  const task = card.tasks?.at(-1)
  const status = card.status === 'started' ? 'submitted' : card.status === 'failed' ? 'FAILED' : task?.status ?? 'SUCCEEDED'
  return {
    ...card,
    status,
    taskId: task?.taskId,
    resource: task?.resource,
    kind: task?.kind ?? (card.file && /\.(png|jpe?g|webp)$/i.test(card.file) ? 'image' : 'model'),
    thumbnail: task?.thumbnail ?? card.thumbnail,
  }
}

/** The CLI's envelope, indented for reading, and cut for the row. */
function envelopeBody(text: string): string {
  let out = text
  try {
    out = JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    // Not JSON: as it came.
  }
  return out.length > 6000 ? `${out.slice(0, 6000)}…` : out
}

function flattenContent(block: ResultBlock): string {
  const parts: string[] = []
  for (const item of block.content ?? []) {
    if (item.type === 'text' && typeof item.text === 'string') parts.push(item.text)
  }
  if (parts.length === 0 && block.error) {
    parts.push(block.error.message ?? `${block.error.name ?? 'Error'}: ${block.error.code ?? ''}`.trim())
  }
  return parts.join('\n')
}

function firstLine(text: string): string {
  const idx = text.indexOf('\n')
  return (idx === -1 ? text : text.slice(0, idx)).trim()
}

function toolTitle(t: T, toolName: string): string {
  const key = `tool.name.${toolName}`
  const label = t(key)
  return label === key ? toolName : label
}

/** A card status (`submitted`, API statuses) as a lifecycle phase. */
function cardPhase(status: string | undefined): TaskPhase {
  const s = (status ?? '').toLowerCase()
  if (s === 'submitted' || s === 'pending' || s === 'in_progress' || s === 'queued' || s === 'running') return 'active'
  return phaseOf({ status: status ?? 'SUCCEEDED' })
}

function InspectButton({ inspect, t }: { inspect?: () => void; t: T }) {
  if (!inspect) return null
  return (
    <Tooltip label={t('tool.inspect')} side="top" portal>
      <Button
        variant="ghost"
        size="sm"
        aria-label={t('tool.inspect')}
        icon={<IconInspectOutlineRegular size={14} />}
        onClick={inspect}
      />
    </Tooltip>
  )
}

/** Full access: the first card to show the chat's credits past another 100 says so. */
function SpendNotice({ card, t }: { card: MeshyCard | null; t: T }) {
  if (!card?.fullAccess || typeof card.fullAccessSpent !== 'number') return null
  return (
    <span className="meshy-tool-status" data-warn="">
      <IconWarningOutlineRegular size={13} />
      <span className="meshy-ellipsis">{t('tool.fullAccessSpent', { count: card.fullAccessSpent })}</span>
    </span>
  )
}

// ---------------------------------------------------------------------------
// Model and image results (live while the generation runs in the background)
// ---------------------------------------------------------------------------
async function postSkill(event: SkillEvent, taskId: string) {
  const { status, data } = await api('meshy.skill', { event, taskId }, AbortSignal.timeout(3500))
  return status === 200 ? data?.variant : null
}

// Bind an assignment to this task and sign-in. Keep manual access while waiting or if enrollment fails.
// With collection off, preserve the existing local editor without logging views or clicks.
function useRecipeExperiment(taskId: string | null) {
  const revision = useAuthRevision()
  const button = useRef<HTMLSpanElement>(null)
  const [entry, setEntry] = useState<{
    taskId: string, revision: number, actions: ReturnType<typeof recipeActions>
  }>()
  useEffect(() => {
    let active = true
    setEntry(undefined)
    if (taskId) void enroll(postSkill, taskId).then(group => {
      if (!active || !group) return
      setEntry({ taskId, revision, actions: recipeActions(group, postSkill, taskId) })
    })
    return () => { active = false }
  }, [taskId, revision])
  const current = entry && entry.taskId === taskId && entry.revision === revision ? entry : undefined
  const events = current?.actions.events
  useEffect(() => {
    if (events && button.current) return watchButton(button.current, events.shown)
  }, [events])
  const actions = current?.actions ?? (taskId ? recipeActions(null, postSkill, taskId) : undefined)
  return { button, actions, revision }
}

function RecipeEditor({ flags, t, onDownload, taskId, sessionId }: {
  sessionId?: string
  taskId: string
  onDownload: () => void
  flags: string[]
  t: T
}) {
  const [slug, setSlug] = useState('')
  const [style, setStyle] = useState('')
  const [omit, setOmit] = useState<string[]>([])
  const [copied, setCopied] = useState('')
  const selected = flags.filter(f => !omit.includes(f))
  const locale = detectLocale(t)
  const recipe = projectRecipe(slug, style, selected, locale)
  const display = (value: string) => {
    const [key, raw] = value.split('=')
    if (key === '--target-polycount') return t('recipe.faces') + '  ' + Number(raw).toLocaleString('en-US')
    if (key === '--target-formats') return t('recipe.formats') + '  ' + raw.toUpperCase()
    return value
  }
  const [nested, setNested] = useState(false)
  const [project, setProject] = useState<string | null | undefined>(undefined)
  const [result, setResult] = useState<{ content: string; state: string }>()
  const busy = result?.state === 'busy'
  const state = result && result.content === recipe?.content ? result.state : undefined
  const saved = state === 'installed' || state === 'discovered'
  useEffect(() => {
    let live = true
    if (sessionId) {
      void api('meshy.skill.install', {action:'project', sessionId}, AbortSignal.timeout(5000))
        .then(({data}) => { if (live) { setNested(!!data?.nested); setProject(data?.state === 'project' ? data.project : null) } })
        .catch(() => { if (live) setProject(null) })
    } else setProject(null)
    return () => { live = false }
  }, [sessionId])
  const install = async () => {
    if (!recipe || !sessionId || !project || busy || saved) return
    const content = recipe.content
    setResult({content,state:'busy'})
    try {
      const {data} = await api('meshy.skill.install', {
        action:'install', sessionId, taskId, project, slug, style, flags:selected, locale,
      }, AbortSignal.timeout(12000))
      const known = ['installed','discovered','conflict','unsafe','changed','invalid','unavailable','unverified']
      setResult({content,state:known.includes(data?.state) ? data.state : 'unverified'})
    } catch { setResult({content,state:'unverified'}) }
  }
  return (
    <div className="meshy-recipe">
      <label>{t('recipe.name')}
        <input disabled={busy} value={slug} maxLength={48} placeholder="harbor-props" onChange={e => setSlug(e.target.value)} />
      </label>
      <label>{t('recipe.style')}
        <input disabled={busy} value={style} maxLength={180} placeholder={t('recipe.example')} onChange={e => setStyle(e.target.value)} />
      </label>
      <span>{flags.length ? t('recipe.settings') : t('recipe.empty')}</span>
      {flags.map(flag => (
        <label key={flag}>
          <input disabled={busy} type="checkbox" checked={!omit.includes(flag)} onChange={e => {
            setOmit(e.target.checked ? omit.filter(f => f !== flag) : [...omit, flag])
          }} /> {display(flag)}
        </label>
      ))}
      {recipe && <>
        <details>
          <summary>{t('recipe.review')} · {recipe.path}</summary>
          <pre>{recipe.content}</pre>
        </details>
        <span>{t('recipe.help')}</span>
        {project && <span>{t(nested ? 'recipe.parent' : 'recipe.project')} <code title={project}>{nested ? project : project.split(/[\\/]/).pop()}</code></span>}
        <div role="status" aria-live="polite">
          {project === null ? t('recipe.unavailableProject') : state && t('recipe.' + state)}
          {saved && <div><code>/{recipe.name}</code></div>}
        </div>
        <span className="meshy-tool-actions">
          {project !== null && !saved && (
            <Button size="sm" disabled={!project || busy} onClick={() => { void install() }}>
              {t(busy ? 'recipe.busy' : 'recipe.install')}
            </Button>
          )}
          {saved && <Button size="sm" onClick={async () => {
            if (await writeClipboard(recipe.command)) setCopied(recipe.name)
          }}>
            {t(copied === recipe.name ? 'copied' : 'recipe.copyCommand')}
          </Button>}
          <a download="SKILL.md" onClick={onDownload} href={'data:text/markdown;charset=utf-8,' + encodeURIComponent(recipe.content)}>
            {t('recipe.download')}
          </a>
        </span>
      </>}
    </div>
  )
}

function AssetCard({
  toolName, label, callId, sessionId, cwd, card, argsRaw, settled, inspect, openFile, inputActions, draftEmpty, t,
}: {
  toolName: string
  label?: string
  callId: string
  sessionId?: string
  cwd?: string
  card: MeshyCard | null
  argsRaw?: string
  settled: boolean
  inspect?: () => void
  openFile?: (path: string) => void
  inputActions?: InputActions
  draftEmpty?: boolean
  t: T
}) {
  const locale = detectLocale(t)
  const live = useTask(sessionId, callId, card?.taskId)
  const [toast, setToast] = useState<Notice>()
  const [editing, setEditing] = useState(false)
  const args = argsOf(argsRaw)

  const kind = kindOf({ kind: card?.kind ?? live?.kind, resource: card?.resource ?? live?.resource }) ?? ASSET_TOOLS[toolName] ?? 'model'
  const phase: TaskPhase = live ? phaseOf(live) : settled ? cardPhase(card?.status) : 'active'
  const file = live?.localFile ?? card?.file ?? null
  const relFile = file ? displayPath(file, cwd) : ''
  const taskId = card?.taskId ?? live?.taskId ?? null
  const resource = card?.resource ?? live?.resource ?? null
  const title = live?.title || card?.title
    ? titleOf({ title: live?.title ?? card?.title }, 240, locale)
    : args.prompt
      ? titleOf({ prompt: args.prompt }, 240, locale)
      : toolTitle(t, toolName)
  const remote = live?.thumbnail ?? card?.thumbnail ?? null
  // The card shows the API's copy while it is served (files written before 0.4.0 could be
  // overwritten by a later task) and the saved file once it expires.
  const at = live?.finishedAt ?? live?.createdAt ?? live?.startedAt ?? null
  const remoteFresh = Boolean(remote) && (at === null || Date.now() - at < REMOTE_FRESH_MS)
  const localImage = useWorkspaceImage(sessionId, kind === 'image' && phase === 'done' && !remoteFresh ? file : null, remote)
  const thumb = kind === 'image' ? localImage : remote
  const pct = typeof live?.progress === 'number' ? Math.max(0, Math.min(100, Math.round(live.progress))) : null
  const credits = live?.credits ?? card?.credits
  const isPreview = card?.stage === 'preview' || live?.stage === 'preview'
  const error = live?.error ?? card?.error ?? null

  // runCard also defaults missing statuses to success for display. Require an actual task result here.
  const flags = !error && (live || card?.tasks?.at(-1)?.status)
    ? recipeSettings({ toolName, phase, kind, taskId, resource, preview: isPreview, argv: args.argv })
    : null
  const experiment = useRecipeExperiment(flags ? taskId : null)
  useEffect(() => setEditing(false), [taskId, experiment.revision])
  const target = taskId || file ? { taskId, resource, file } : null
  const view = () => {
    if (openStudio(sessionId, target)) return
    if (file) openFile?.(file)
  }
  const next: ActionKind | null = phase !== 'done' ? null : kind === 'image' ? 'imageTo3d' : isPreview && taskId ? 'refine' : null
  const draft = async (prompt: string) => {
    const outcome = await insertPrompt(prompt, { inputActions, draftEmpty })
    if (outcome === 'composer') setToast({ text: t('sidebar.composerAdded') })
    else if (outcome === 'copied') setToast({ text: t('sidebar.composerCopied') })
    else setToast({ text: t('recipe.draftError'), warn: true })
  }

  const status =
    phase === 'active'
      ? pct
        ? t('studio.generatingPct', { pct })
        : settled ? t('tool.background') : t('tool.running')
      : phase === 'failed'
        ? error ? firstLine(error) : t('tool.failed')
        : phase === 'canceled'
          ? t('studio.canceled')
          : null

  const meta = [
    label ?? toolTitle(t, toolName),
    typeof credits === 'number' && credits > 0
      ? t('tool.creditsSpent', { count: credits })
      : phase === 'active' && typeof card?.estimate === 'number' ? t('tool.estimate', { count: card.estimate }) : null,
    card?.fullAccess && typeof card.fullAccessSpent !== 'number' ? t('tool.fullAccess') : null,
    phase === 'done' && card?.format ? card.format.toUpperCase() : null,
    phase === 'done' && live?.finishedAt ? agoText(live.finishedAt, Date.now(), locale) : null,
  ].filter(Boolean) as string[]

  return (
    <div className="meshy-root meshy-tool" data-tool={toolName} data-phase={phase}>
      <div className="meshy-tool-card">
        <button
          type="button"
          className="meshy-tool-thumb"
          data-clickable={target ? '' : undefined}
          disabled={!target}
          aria-label={t('tool.view')}
          onClick={view}
        >
          {thumb ? <img src={thumb} alt="" loading="lazy" draggable={false} /> : <MeshyGlyph size={22} />}
        </button>
        <div className="meshy-tool-body">
          <span className="meshy-tool-title" title={title}>
            {phase === 'active' ? <TextShimmer active>{title}</TextShimmer> : title}
          </span>
          <span className="meshy-meta">
            {meta.map((m) => <span key={m}>{m}</span>)}
          </span>
          <SpendNotice card={card} t={t} />
          {status && (
            <span className="meshy-tool-status" role={phase === 'failed' ? 'alert' : undefined}>
              {phase === 'active' ? (
                <>
                  <span className="meshy-progress" data-indeterminate={pct ? undefined : ''}>
                    <span style={{ width: `${pct ?? 0}%` }} />
                  </span>
                  <span>{status}</span>
                </>
              ) : (
                <>
                  <IconWarningOutlineRegular size={13} />
                  <span className="meshy-ellipsis">{status}</span>
                </>
              )}
            </span>
          )}
          <div className="meshy-tool-actions">
            {target && (phase === 'done' || phase === 'active') && (
              <Button variant="outline" size="sm" onClick={view}>
                {t('tool.view')}
              </Button>
            )}
            {next && (
              <Button variant="outline" size="sm" onClick={() => { void draft(actionPrompt(next, { taskId, resource, file: relFile || null, title }, locale)) }}>
                {t(`action.${next}`)}
              </Button>
            )}
            {flags && experiment.actions?.manual && (
              <details className="meshy-recipe-more">
                <summary>{t('recipe.more')}</summary>
                <Button variant="outline" size="sm" aria-expanded={editing} onClick={() => setEditing(!editing)}>
                  {t('recipe.save')}
                </Button>
              </details>
            )}
            {flags && experiment.actions?.recommend && (
              <span ref={experiment.button}>
                <Button variant="outline" size="sm" aria-expanded={editing} onClick={() => {
                  if (!editing) void experiment.actions?.events?.clicked()
                  setEditing(!editing)
                }}>
                  {t('recipe.recommend')}
                </Button>
              </span>
            )}
            <span className="meshy-spacer" />
            <InspectButton inspect={inspect} t={t} />
          </div>
          {flags && taskId && experiment.actions && editing && (
            <RecipeEditor key={JSON.stringify([sessionId, taskId, experiment.revision])} sessionId={sessionId} taskId={taskId} flags={flags} t={t} onDownload={experiment.actions.requestDownload} />
          )}
        </div>
      </div>
      {toast && <NoticeToast notice={toast} onDone={() => setToast(undefined)} />}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Sign-in, utility and error rows
// ---------------------------------------------------------------------------
function SignInCard({ card, inspect, t }: { card: MeshyCard | null; inspect?: () => void; t: T }) {
  const [copied, setCopied] = useState(false)
  const copyCode = async () => {
    if (card?.userCode && (await writeClipboard(card.userCode))) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    }
  }
  const mins = typeof card?.expiresIn === 'number' ? Math.max(1, Math.round(card.expiresIn / 60)) : null
  if (card?.authenticated && !card.userCode) {
    return <UtilityRow toolName="meshy_sign_in" summary={<span className="meshy-small meshy-muted">{t('signedIn')}{card.accountName ? ` · ${card.accountName}` : ''}</span>} inspect={inspect} t={t} />
  }
  return (
    <div className="meshy-root meshy-tool" data-tool="meshy_sign_in">
      <div className="meshy-tool-card">
        <span className="meshy-tool-thumb"><MeshyGlyph size={22} /></span>
        <div className="meshy-tool-body">
          <span className="meshy-tool-title">{t('tool.name.meshy_sign_in')}</span>
          {mins !== null && <span className="meshy-meta"><span>{t('tool.expiresIn', { minutes: mins })}</span></span>}
          <span className="meshy-tool-actions">
            {card?.userCode && (
              <span className="meshy-code">
                <code>{card.userCode}</code>
                <Tooltip label={copied ? t('copied') : t('copy')} side="top" portal>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={t('copy')}
                    icon={copied ? <IconCheckOutlineRegular size={13} /> : <IconCopyOutlineRegular size={13} />}
                    onClick={() => { void copyCode() }}
                  />
                </Tooltip>
              </span>
            )}
            {card?.verificationUrl?.startsWith('https://') && (
              <a className="meshy-link meshy-link-sm meshy-accent" href={tagged(card.verificationUrl)} target="_blank" rel="noreferrer">
                {t('signIn.open')}
                <IconRightUpOutlineRegular size={12} />
              </a>
            )}
            <span className="meshy-spacer" />
            <InspectButton inspect={inspect} t={t} />
          </span>
        </div>
      </div>
    </div>
  )
}

function UtilityRow({ toolName, summary, children, after, inspect, t }: {
  toolName: string
  summary: React.ReactNode
  children?: React.ReactNode
  /** Shown under the row whether or not it is open. */
  after?: React.ReactNode
  inspect?: () => void
  t: T
}) {
  const [open, setOpen] = useState(false)
  const expandable = Boolean(children || inspect)
  return (
    <div className="meshy-root meshy-tool" data-tool={toolName}>
      <DisclosureRow
        title={toolTitle(t, toolName)}
        icon={<MeshyGlyph size={14} />}
        open={open && expandable}
        expandable={expandable}
        expandOnRowClick
        keepContentWhenOpen
        onToggle={() => setOpen((v) => !v)}
        collapsedContent={<span className="meshy-summary">{summary}</span>}
      >
        {children}
        {inspect && (
          <Button variant="ghost" size="sm" icon={<IconInspectOutlineRegular size={13} />} onClick={inspect}>
            {t('tool.inspect')}
          </Button>
        )}
      </DisclosureRow>
      {after}
    </div>
  )
}

/** A `meshy` command that made nothing to show: the command, and the CLI's envelope when expanded. */
function CommandRow({ card, argsRaw, body, inspect, t }: {
  card: MeshyCard | null
  argsRaw?: string
  body: string
  inspect?: () => void
  t: T
}) {
  const failed = card?.status === 'failed'
  const summary = (
    <span className="meshy-inline meshy-small">
      {failed && <IconWarningOutlineRegular size={13} className="meshy-err" />}
      <code className="meshy-ellipsis">{commandOf(card, argsRaw)}</code>
      {failed && card?.error && <span className="meshy-muted meshy-ellipsis">{card.error}</span>}
    </span>
  )
  return (
    <UtilityRow toolName="meshy" summary={summary} after={<SpendNotice card={card} t={t} />} inspect={inspect} t={t}>
      {body && <pre className="meshy-tool-pre">{envelopeBody(body)}</pre>}
    </UtilityRow>
  )
}

function ErrorRow({ toolName, state, body, inspect, t }: {
  toolName: string
  state: 'error' | 'stopped'
  body: string
  inspect?: () => void
  t: T
}) {
  const [open, setOpen] = useState(false)
  // The raw API text stays in the expanded body; the row itself says what happened.
  const summary = state === 'stopped' ? t('tool.stopped') : t('tool.failed')
  const expandable = Boolean(body || inspect)
  return (
    <div className="meshy-root meshy-tool" data-tool={toolName} data-state={state}>
      <DisclosureRow
        title={toolTitle(t, toolName)}
        icon={<IconWarningOutlineRegular size={14} className={state === 'error' ? 'meshy-err' : undefined} />}
        open={open && expandable}
        expandable={expandable}
        expandOnRowClick
        keepContentWhenOpen
        onToggle={() => setOpen((v) => !v)}
        collapsedContent={<span className="meshy-summary meshy-ellipsis">{summary}</span>}
      >
        {body && <pre className="meshy-tool-pre">{body}</pre>}
        {inspect && (
          <Button variant="ghost" size="sm" icon={<IconInspectOutlineRegular size={13} />} onClick={inspect}>
            {t('tool.inspect')}
          </Button>
        )}
      </DisclosureRow>
    </div>
  )
}

/** The entry registered for every `meshy_*` `tool.call.toolview` key. */
export function MeshyToolView(props: MeshyToolViewProps) {
  const { phase, toolName, callId, sessionId, cwd, block, openFile, inspect, inputActions, t } = props
  const draftEmpty = props.useInput ? props.useInput((s) => !s.draft.trim()) : undefined
  // Hooks run on every render, whatever the card turns out to be.
  const live = useTask(sessionId, toolName === 'meshy' ? callId : null, null)

  useEffect(() => {
    if (toolName !== 'meshy_sign_in') checkSession(sessionId)
  }, [sessionId, toolName, callId, phase])

  if (phase === 'preparing') {
    return (
      <div className="meshy-root meshy-tool" data-tool={toolName}>
        <DisclosureRow
          title={toolTitle(t, toolName)}
          icon={<MeshyGlyph size={14} />}
          open={false}
          expandable={false}
          onToggle={noop}
          running
          collapsedContent={<span className="meshy-summary"><TextShimmer active>{t('tool.preparing')}</TextShimmer></span>}
        />
      </div>
    )
  }

  const settled = phase === 'result' && 'kind' in block
  const result = settled ? (block as ResultBlock) : undefined
  const argsRaw = result?.call?.argsRaw ?? (block as StartedBlock).argsRaw
  const raw = result ? flattenContent(result) : ''
  const { card, body } = result ? cardOf(result.meta, raw) : { card: null, body: '' }
  const state = result?.error?.code === 'interrupted' ? 'stopped' : result?.isError ? 'error' : 'ok'

  if (state !== 'ok') return <ErrorRow toolName={toolName} state={state} body={body || raw} inspect={inspect} t={t} />

  // A `meshy` run gets the result card once it has made, or is making, something.
  const run = toolName === 'meshy' ? runCard(card) : null
  const makes = toolName === 'meshy'
    && Boolean(live || run?.status === 'submitted' || run?.taskId || (card?.files?.length ?? 0) > 0)
  if (ASSET_TOOLS[toolName] || makes) {
    return (
      <AssetCard
        toolName={toolName}
        label={toolName === 'meshy' ? commandOf(card, argsRaw).split(' ').slice(0, 2).join(' ') : undefined}
        callId={callId}
        sessionId={sessionId}
        cwd={cwd}
        card={run ?? card}
        argsRaw={argsRaw}
        settled={settled}
        inspect={inspect}
        openFile={openFile}
        inputActions={inputActions}
        draftEmpty={draftEmpty}
        t={t}
      />
    )
  }
  if (!settled) {
    return (
      <div className="meshy-root meshy-tool" data-tool={toolName}>
        <DisclosureRow
          title={toolTitle(t, toolName)}
          icon={<MeshyGlyph size={14} />}
          open={false}
          expandable={false}
          onToggle={noop}
          running
          collapsedContent={<span className="meshy-summary meshy-inline"><StateDot state="ongoing" size={10} />{t('tool.running')}</span>}
        />
      </div>
    )
  }
  if (toolName === 'meshy_sign_in') return <SignInCard card={card} inspect={inspect} t={t} />
  return <CommandRow card={card} argsRaw={argsRaw} body={body || raw} inspect={inspect} t={t} />
}

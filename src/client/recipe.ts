import { settings } from '../../lib/project-recipe.js'
export { projectRecipe } from '../../lib/project-recipe.js'

// Only read explicit, typed settings from the original argument array. The display command
// loses quoting and may contain prompts, file names, credentials or signed URLs.
export function recipeSettings(run: {
  toolName: string
  phase: string
  kind: string
  taskId?: string | null
  resource?: string | null
  preview: boolean
  argv?: string[]
}): string[] | null {
  const { argv, resource } = run
  if (run.toolName !== 'meshy' || run.phase !== 'done' || run.kind !== 'model'
    || run.preview || !run.taskId || !argv || !resource
    || !['text-to-3d', 'image-to-3d', 'multi-image-to-3d'].includes(resource)) return null
  const make = argv[0] === 'make'
  if (!make && (argv[0] !== resource || argv[1] !== 'create')) return null
  if (argv.some(a => /^--(dry-run|help)(=|$)/.test(a))) return null
  const selected = new Map<string, string>()
  for (let i = make ? 1 : 2; i < argv.length; i++) {
    if (argv[i] === '--') break
    const [flag, inline] = argv[i].split(/=(.*)/s)
    const rule = settings.get(flag)
    if (!rule) continue
    const toggle = flag === '--enable-pbr' || flag === '--should-texture'
    const value = inline ?? (toggle ? 'true' : argv[i + 1])
    if (value && rule.test(value)) selected.set(flag, value)
  }
  return Array.from(selected, ([flag, value]) => flag + '=' + value)
}

// Transport sends only the event name and task ID to the plugin host. No prompt or login data.
export type SkillEvent = 'skill_eligible' | 'skill_shown' | 'skill_clicked' | 'skill_download_requested'
type Post = (event: SkillEvent, taskId: string) => Promise<unknown>
export type SkillGroup = 'control' | 'treatment' | 'off'

export async function enroll(post: Post, taskId: string): Promise<SkillGroup | null> {
  try {
    const group = await post('skill_eligible', taskId)
    if (group === 'control' || group === 'treatment' || group === 'off') return group
  } catch { /* Unassigned cards must not leak into the treatment arm. */ }
  return null
}

// One exposure and one expansion per card. A click before IntersectionObserver fires also
// proves exposure. Serialize both writes so the click cannot race its impression.
export function cardEvents(post: Post, taskId: string) {
  let exposure: Promise<unknown> | undefined
  let click: Promise<unknown> | undefined
  const shown = () => exposure ??= post('skill_shown', taskId).catch(() => null)
  const clicked = () => click ??= shown().then(() => post('skill_clicked', taskId)).catch(() => null)
  return { shown, clicked }
}

// Manual access is identical across arms. Only the prominent CTA records impressions
// and opens. With collection off, keep the local editor but never dispatch events.
export function recipeActions(group: SkillGroup | null, post: Post, taskId: string) {
  return {
    manual: true,
    recommend: group === 'treatment' || group === 'off',
    events: group === 'treatment' ? cardEvents(post, taskId) : undefined,
    // Never prevent the native download or interpret the click as a completed save.
    requestDownload: () => {
      if (group === 'control' || group === 'treatment') void post('skill_download_requested', taskId).catch(() => null)
    },
  }
}

// Observe the actual button area, not the moment the card is mounted in a long chat.
export function watchButton(element: Element, onShown: () => unknown) {
  if (typeof IntersectionObserver === 'undefined') return
  let visible = false
  const check = () => {
    if (visible && document.visibilityState === 'visible') {
      stop()
      onShown()
    }
  }
  const observer = new IntersectionObserver(entries => {
    const row = entries.at(-1)
    visible = !!row?.isIntersecting && row.intersectionRatio >= 0.5
    check()
  }, { threshold: 0.5 })
  function stop() {
    observer.disconnect()
    document.removeEventListener('visibilitychange', check)
  }
  document.addEventListener('visibilitychange', check)
  observer.observe(element)
  return stop
}

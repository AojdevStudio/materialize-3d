import { STEP_LINES } from '../../sidecar/src/protocol'
import { fileName } from './files'
import type { ChatItem } from './transcript'

export function buildActivity(items: ChatItem[]) {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.kind === 'user') break
    if (item.kind === 'handoff' && item.state === 'running') return item.progress?.doing || STEP_LINES.helper.doing
    if (item.kind !== 'trace' || !item.running) continue
    const step = [...item.lines].reverse().find((line) => line.kind === 'tool' && line.state === 'running')
    if (step?.kind !== 'tool') continue
    const target = ['read', 'write', 'slice'].includes(step.action) && fileName(step.summary)
    return target ? `${step.doing} ${target}` : step.doing
  }
  return 'Building'
}

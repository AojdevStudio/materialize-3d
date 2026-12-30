import { STEP_LINES, type Turn } from '../../sidecar/src/protocol'
import { fileName } from './files'
import { useModelName } from './ModelName'
import type { ChatItem } from './transcript'

export function buildActivity(items: ChatItem[]) {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.kind === 'user') break
    if (item.kind === 'handoff' && item.state === 'running') return item.progress?.doing || STEP_LINES.helper.doing
    if (item.kind !== 'trace' || !item.running) continue
    const step = item.lines.find((line) => line.kind === 'tool' && line.state === 'running')
    if (step?.kind !== 'tool') continue
    const target = ['read', 'write', 'slice'].includes(step.action) && fileName(step.summary)
    return target ? `${step.doing} ${target}` : step.doing
  }
  return 'Building'
}

export function BuildDetails({ turn }: { turn: Turn | null }) {
  const name = useModelName()
  return (
    <footer className="build-details">
      Open another design any time. This one keeps building.
      {turn && (
        <details>
          <summary>Show technical details</summary>
          <dl>
            {turn.engine && <><dt>Engine</dt><dd>{turn.engine}</dd></>}
            <dt>Lead</dt><dd>{name(turn.model)}</dd>
            {turn.helper && <><dt>Helper</dt><dd>{name(turn.helper)}</dd></>}
          </dl>
        </details>
      )}
    </footer>
  )
}

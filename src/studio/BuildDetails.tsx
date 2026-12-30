import type { Turn } from '../../sidecar/src/protocol'
import { ENGINE_NAMES } from './EngineSwitch'
import { useModelName } from './ModelName'
import { useElapsed } from './Trace'

function Elapsed({ startedMs }: { startedMs: number }) {
  const elapsed = useElapsed(startedMs)
  if (elapsed === undefined) return null
  const seconds = Math.floor(elapsed / 1000)
  const minutes = Math.floor(seconds / 60)
  return <strong>{minutes > 0 && `${minutes} min `}{seconds % 60} s so far.</strong>
}

export function BuildDetails({ turn }: { turn: Turn }) {
  const name = useModelName()
  return (
    <>
      <Elapsed startedMs={turn.startedMs} /> Open another design any time. This one keeps building.
      <details>
        <summary>Show technical details</summary>
        <dl>
          {turn.engine && <><dt>Engine</dt><dd>{ENGINE_NAMES[turn.engine]}</dd></>}
          <dt>Lead</dt><dd>{name(turn.model)}</dd>
          {turn.helper && <><dt>Helper</dt><dd>{name(turn.helper)}</dd></>}
        </dl>
      </details>
    </>
  )
}

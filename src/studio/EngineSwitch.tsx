import { useEffect, useRef, useState } from 'react'
import type { Engine, Need } from '../../sidecar/src/protocol'
import { sidecar as ask } from './api'

/** The Blender engine's own needs, apart from those every engine shares. */
export type EngineNeed = Extract<Need, { kind: 'blender' | 'blender-server' | 'blender-bridge' }>
const isEngineNeed = (need: Need): need is EngineNeed => need.kind === 'blender' || need.kind === 'blender-server' || need.kind === 'blender-bridge'

const ENGINE_NAMES: Record<Engine, string> = { manifold: 'Manifold', blender: 'Blender' }
/** What each engine is for, said without ranking them. */
const ENGINE_HINTS: Record<Engine, string> = { manifold: 'precise fit parts', blender: 'organic shapes' }

/**
 * The engine the start screen's next chat builds with, and what the Blender engine still needs on this machine. Each
 * start screen showing, each pick, each change of `sidecar`, the sidecar's state, each `recheck`, and each return to
 * the window, as after installing Blender, checks Blender again. `needs` is null while a check runs, so Send waits for
 * its answer, and a check that a newer one overtook is dropped. `shown` keeps the last answer meanwhile, and after a
 * check that fails, so the fix line and its Check again stay on screen. `failed` holds from a check that fails until one
 * answers, so a first check that fails still offers Check again, and Send waits for an answer.
 */
export function useStartEngine(onStart: boolean, sidecar: string, onError: (message: string) => void) {
  const [engine, setEngine] = useState<Engine>('manifold')
  const [shown, setShown] = useState<EngineNeed[] | null>(null)
  const [checking, setChecking] = useState(true)
  const [failed, setFailed] = useState(false)
  const checks = useRef(0)
  const [asked, setAsked] = useState(0)
  const recheck = () => setAsked((n) => n + 1)
  useEffect(() => {
    if (!onStart) return
    window.addEventListener('focus', recheck)
    return () => window.removeEventListener('focus', recheck)
  }, [onStart])
  useEffect(() => {
    if (!onStart) return
    const check = ++checks.current
    setChecking(true)
    void ask('setup.check', { engine: 'blender' }).then(
      (found) => {
        if (check !== checks.current) return
        setShown(found.filter(isEngineNeed))
        setFailed(false)
        setChecking(false)
      },
      (err: unknown) => {
        if (check !== checks.current) return
        setFailed(true)
        onError(String(err))
      },
    )
  }, [onStart, engine, sidecar, asked, onError])
  return { engine, pick: setEngine, needs: checking ? null : shown, shown, failed, recheck }
}

const Lock = () => (
  <svg viewBox="0 0 16 16" width={12} height={12} aria-hidden="true">
    <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" fill="none" stroke="currentColor" strokeWidth={1.4} />
    <path d="M5.5 7V5a2.5 2.5 0 015 0v2" fill="none" stroke="currentColor" strokeWidth={1.4} />
  </svg>
)

type Props =
  /** A new chat: both engines, as a switch. `missing` marks Blender when this machine cannot run it yet. */
  | { engine: Engine; fixed: false; missing: boolean; onPick: (engine: Engine) => void }
  /** A chat that exists builds with the engine it started with, shown as locked text. */
  | { engine: Engine; fixed: true }

/** The Engine choice in the composer bar, beside the Lead and Helper pickers. */
export function EngineSwitch(props: Props) {
  return (
    <span className="model-picker engine-picker" title={props.fixed ? 'Set when the chat started' : undefined}>
      <span className="model-role">Engine</span>
      {props.fixed ? (
        <span className="engine-fixed" data-testid="engine-fixed">
          <Lock />
          {ENGINE_NAMES[props.engine]}
        </span>
      ) : (
        <span className="engine-switch" role="radiogroup" aria-label="Engine" data-testid="engine-switch">
          {(['manifold', 'blender'] as const).map((engine) => (
            <button type="button" key={engine} role="radio" aria-checked={props.engine === engine} onClick={() => props.onPick(engine)}>
              {ENGINE_NAMES[engine]}
              {engine === 'blender' && props.missing && (
                <span className="engine-warn" aria-label="needs setup">
                  !
                </span>
              )}
            </button>
          ))}
        </span>
      )}
    </span>
  )
}

/**
 * The line under a new chat's prompt box: what the picked engine is for, or the one fix it still needs. A check that
 * failed with no fix to show says so, with Check again.
 */
export function EngineHint({ engine, need, failed, onCheck }: { engine: Engine; need: EngineNeed | undefined; failed: boolean; onCheck: () => void }) {
  if (need === undefined && !failed) {
    return (
      <p className="engine-hint" data-testid="engine-hint">
        {`${ENGINE_NAMES[engine]}: ${ENGINE_HINTS[engine]}`}
      </p>
    )
  }
  return (
    <p className="engine-hint fix" data-testid="engine-hint">
      <span>{need?.fix ?? `The ${ENGINE_NAMES[engine]} check did not finish.`}</span>
      <button type="button" className="engine-check" onClick={onCheck} data-testid="engine-check">
        Check again
      </button>
    </p>
  )
}

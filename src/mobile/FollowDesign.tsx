import { useEffect, useState } from 'react'
import { stepWords, type Step } from './conversation'
import { canStop, errorText, remoteJson } from './remote'
import './FollowDesign.css'

const labels = { read: 'Read', write: 'Shape', run: 'Build', slice: 'Print file', helper: 'Helper', other: 'Step' }

/** The latest actual steps, newest at the top. The full record is in Steps. */
export function BuildRail({ steps }: { steps: Step[] }) {
  if (!steps.length) return null
  return (
    <ol className="build-rail" aria-hidden="true">
      {steps.slice(-4).reverse().map(step =>
        <li key={step.at} data-state={step.state}>{labels[step.action]}</li>
      )}
    </ol>
  )
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [])
  const seconds = Math.floor((now - since) / 1000)
  if (!(seconds >= 0)) return null
  return <strong>{seconds >= 60 && `${Math.floor(seconds / 60)} min `}{seconds % 60} s so far. </strong>
}

export function BuildStatus({ current, since }: { current?: Step; since?: number }) {
  const call = current?.calls[current.calls.length - 1]
  return (
    <section className="build-status">
      <span className="shelf-state" data-tone="working">Building</span>
      <h2 aria-live="polite">{current ? stepWords[current.action].running : 'Working on your design'}</h2>
      {call?.kind === 'handoff' && call.progress?.doing && <p>{call.progress.doing}</p>}
      <p>{since !== undefined && <Elapsed since={since} />}You can close the app. Your Mac keeps going.</p>
    </section>
  )
}

/** Keyed by connection and work. Only a chat update can end the running state. */
export function StopBuild({ project, work }: { project: string; work: string }) {
  const [allowed, setAllowed] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  useEffect(() => {
    let current = true
    canStop().then(ok => { if (current) setAllowed(ok) }, () => {})
    return () => { current = false }
  }, [])
  if (!allowed) return null

  const stop = async () => {
    setPending(true)
    setError(undefined)
    try {
      const reply = await remoteJson<{ stopped: boolean }>(`/api/v1/chats/${encodeURIComponent(project)}/stop`, { method: 'POST', body: { work } })
      if (!reply?.stopped) throw new Error('Your Mac did not confirm the stop.')
    } catch (err) {
      setError(errorText(err))
      setPending(false)
    }
  }
  return (
    <>
      <button type="button" className="build-stop" aria-label="Stop building" disabled={pending} onClick={stop}>
        <span aria-hidden="true" />
      </button>
      {error && <p role="alert">{error}</p>}
    </>
  )
}

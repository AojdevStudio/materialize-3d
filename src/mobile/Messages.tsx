import { Fragment, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Role, Waiting } from '../../sidecar/src/protocol'
import mark from '../assets/brand/mark-small-32.svg'
import { fileName } from '../studio/files'
import { useModelName } from '../studio/ModelName'
import Markdown from '../studio/Markdown'
import type { ChatItem } from '../studio/transcript'
import { useChatScroll } from '../studio/useChatScroll'
import { DemoBanner } from './DemoGuide'
import { stepWords, type Step, type Turn } from './conversation'
import { BackIcon, CloseIcon, ListIcon, standingIcons } from './icons'
import { openSheet } from './sheet'

type OnError = (message: string) => void

type Choose = (role: Role, button: HTMLButtonElement) => void

function Interruption({ waiting, onChoose }: { waiting: Waiting; onChoose: Choose }) {
  const name = useModelName()
  if (waiting.kind === 'login') return <p>On your Mac, open Materialize 3D. {waiting.fix}</p>
  const { retired } = waiting
  return (
    <div className="chat-error">
      {retired ? (
        <>
          <strong>This AI was retired</strong>
          <p>{name(retired.model)} is no longer available. Your next message will use the AI you choose.</p>
          <button type="button" className="mobile-secondary" aria-haspopup="dialog"
            onClick={(event) => onChoose(retired.role, event.currentTarget)}>Choose another AI</button>
        </>
      ) : waiting.fix === 'Go on' ? (
        <p>Materialize 3D was updated. Choose Go on in this chat on your Mac.</p>
      ) : (
        <>
          <strong>That did not work.</strong>
          <p>Try again on your Mac or ask for the change again here.</p>
        </>
      )}
      <details>
        <summary>Details</summary>
        <pre>{waiting.detail}</pre>
      </details>
    </div>
  )
}

const marks = { done: standingIcons.ready, running: standingIcons.progress, failed: <CloseIcon circled />, stopped: standingIcons.empty }

function StepLine({ step, open, toggle, onError }: { step: Step; open: boolean; toggle: (open: boolean) => void; onError: OnError }) {
  const { action, state, calls, notes } = step
  return (
    <li data-state={state}>
      {marks[state]}
      <div>
        <strong>{stepWords[action][state]}{calls.length > 1 && ` (${calls.length})`}</strong>
        {notes.map((note, i) => <div key={i} className="msg-agent"><Markdown text={note.text} onError={onError} /></div>)}
        <details open={open} onToggle={(event) => event.currentTarget.open !== open && toggle(event.currentTarget.open)}>
          <summary>Details</summary>
          {calls.map((call, i) => (
            <Fragment key={i}>
              <pre>{call.kind === 'tool' ? call.detail : call.task}</pre>
              {call.kind === 'handoff' && call.progress && (
                <pre>
                  {call.progress.steps} {call.progress.steps === 1 ? 'step' : 'steps'}
                  {call.progress.doing && ` · ${call.progress.doing}`}
                </pre>
              )}
              {call.result && <pre>{call.result}</pre>}
            </Fragment>
          ))}
        </details>
      </div>
    </li>
  )
}

function Steps({ title, standing, steps, running, close, onError }: {
  title: string
  standing: ReactNode
  steps: Step[]
  running: boolean
  close: () => void
  onError: OnError
}) {
  const banner = useContext(DemoBanner)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => openSheet(dialog.current), [])
  /** The calls whose details the person opened, by place in the turn. A step that ends can join the one before it. */
  const [opened, setOpened] = useState<number[]>([])
  return (
    <dialog ref={dialog} className="mobile-steps" aria-labelledby="steps-heading" onClose={close}>
      <header>
        <button type="button" className="mobile-back" aria-label="Back" onClick={close}><BackIcon /></button>
        <h2 id="steps-heading">{running ? 'Steps so far' : 'Steps'}</h2>
      </header>
      {banner}
      <section aria-label="Work on this design">
        <h3>{title}</h3>
        {standing}
        <ol aria-live="polite">
          {steps.map((step) => {
            const places = step.calls.map((_, i) => step.at + i)
            return (
              <StepLine key={step.at} step={step} onError={onError} open={places.some((place) => opened.includes(place))}
                toggle={(open) => setOpened((before) => [...before.filter((place) => !places.includes(place)), ...(open ? places : [])])} />
            )
          })}
        </ol>
      </section>
      <button type="button" className="mobile-primary" onClick={close}>Return to chat</button>
    </dialog>
  )
}

interface MessageProps {
  build?: ReactNode
  title: string
  standing: ReactNode
  items: ChatItem[]
  turns: Turn[]
  running: boolean
  online: boolean
  waiting: Waiting | null
  hidden: boolean
  children: ReactNode
  notice: string
  onChoose: Choose
  onError: OnError
}

export default function Messages({ build, title, standing, items, turns, running, online, waiting, hidden, onChoose, onError, children, notice }: MessageProps) {
  /** The place of the turn whose Steps are open. Turns only come after it, since the chat is read whole first. */
  const [open, setOpen] = useState<number | null>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const { list, end } = useChatScroll(items, running, { hidden, keepPlace: true, readingSteps: open !== null, notice: `${waiting?.kind}:${notice}` })
  useEffect(() => {
    if (open !== null) return () => opener.current?.focus({ preventScroll: true })
  }, [open])
  // A waiting event can reach the phone before the first whole read.
  const shown: Turn[] = waiting && turns.length === 0 ? [{ answers: [], steps: [] }] : turns
  const latest = shown.length - 1
  const banner = useContext(DemoBanner)
  return (
    <>
      <div ref={list} className="messages" data-testid="messages">
        {shown.map(({ user, answers, steps }, i) => {
          const files = user ? [...user.images, ...user.files] : []
          const interrupted = i === latest && waiting
          return (
            <Fragment key={i}>
              {user && (
                <div className="msg-user">
                  {files.length > 0 && <ul className="msg-files">{files.map((rel) => <li key={rel}>{fileName(rel)}</li>)}</ul>}
                  {user.text && <div className="bubble">{user.text}</div>}
                </div>
              )}
              {(answers.length > 0 || steps.length > 0 || interrupted) && (
                <div className="msg-byline"><img src={mark} alt="" width="24" height="24" />Materialize 3D</div>
              )}
              {answers.map((text, j) => <div key={j} className="msg-agent"><Markdown text={text} onError={onError} /></div>)}
              {interrupted && <Interruption waiting={interrupted} onChoose={onChoose} />}
              {i === latest && build}
              {steps.length > 0 && (
                <button
                  type="button"
                  className="mobile-link see-steps"
                  aria-haspopup="dialog"
                  onClick={() => setOpen(i)}
                  ref={(button) => {
                    if (button && i === open) opener.current = button
                  }}
                >
                  <ListIcon />{i === latest && running ? 'See the steps so far' : 'See the steps'}
                </button>
              )}
            </Fragment>
          )
        })}
        {latest < 0 && build}
        {running && online && !waiting && !build && (
          <p className="chat-working">
            {banner
              ? 'This sample stays at work, so it takes no reply. The other three do.'
              : 'You can write while your Mac works, or close the app. The work goes on.'}
          </p>
        )}
        {children}
        <div ref={end} />
      </div>
      {open !== null && (
        <Steps
          title={title}
          standing={standing}
          steps={shown[open].steps}
          running={open === latest && running}
         
          onError={onError}
          close={() => setOpen(null)}
        />
      )}
    </>
  )
}

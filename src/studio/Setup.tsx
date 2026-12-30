import type { ComponentType, ReactNode } from 'react'
import type { Setup } from '../../sidecar/src/protocol'
import cameraArt from '../assets/setup/camera.webp'
import lampArt from '../assets/setup/lamp.webp'
import planterArt from '../assets/setup/planter.webp'
import TopBar from './TopBar'
import SetupCheck from './SetupCheck'
import SetupModel from './SetupModel'
import SetupPrinter from './SetupPrinter'
import SetupReady from './SetupReady'
import { saveSetup } from './store'
import './setup.css'

/** What every step's screen gets. `signIn` is a running sign-in's question. `refused` is the provider a waiting turn needs a new sign-in to. */
export type StepProps = {
  next: () => Promise<void>
  back: () => Promise<void>
  reopened: boolean
  onError: (message: string) => void
  signIn: ReactNode
  refused?: string
}

const STEPS: readonly { step: Setup['step']; name: string; numbered: boolean; Screen: ComponentType<StepProps> }[] = [
  { step: 'welcome', name: 'Set up Materialize 3D', numbered: false, Screen: SetupCheck },
  { step: 'check', name: 'Check your Mac', numbered: false, Screen: SetupCheck },
  { step: 'model', name: 'Pick a model', numbered: true, Screen: SetupModel },
  { step: 'printer', name: 'Your printer', numbered: true, Screen: SetupPrinter },
  { step: 'ready', name: 'Ready', numbered: false, Screen: SetupReady },
]
const NUMBERED = STEPS.filter((entry) => entry.numbered)

type Shared = Omit<StepProps, 'next' | 'back' | 'reopened'> & { error: ReactNode }

const indexOf = (step: Setup['step']) => Math.max(0, STEPS.findIndex((entry) => entry.step === step))

/** First-launch setup, on the step the store keeps, until it is done. A step this build lacks starts it over. */
export default function SetupFlow({ setup, ...shared }: Shared & { setup: Setup }) {
  const at = indexOf(setup.step)
  const { step } = STEPS[at]
  // `welcome` and `check` share the first-run screen, so advancing from `welcome` goes straight to `model`.
  const following = step === 'welcome' ? STEPS.find((entry) => entry.step === 'model') : STEPS[at + 1]
  const before = step === 'welcome' || step === 'check' ? undefined : STEPS[at - 1]
  const save = (change: Setup) => saveSetup(change).catch((err: unknown) => shared.onError(String(err)))
  const next = () => save(following === undefined ? { step, done: true } : { step: following.step, done: false })
  const back = async () => {
    if (before !== undefined) await save({ step: before.step, done: false })
  }

  return <SetupShell at={at} next={next} back={back} reopened={false} {...shared} />
}

/** One step of setup opened again, as Fix in setup does. Going on, or Back, ends it there. The stored setup stays done. */
export function SetupStep({ step, onDone, ...shared }: Shared & { step: Setup['step']; onDone: (wentOn: boolean) => void }) {
  return <SetupShell at={indexOf(step)} next={async () => onDone(true)} back={async () => onDone(false)} reopened {...shared} />
}

function SetupShell({ at, next, back, reopened, error, ...shared }: StepProps & { at: number; error: ReactNode }) {
  const { step, name, numbered, Screen } = STEPS[at]
  return (
    <>
      <TopBar mode="plain" />
      <main className="setup-screen" data-testid="setup">
        <div className="setup-showcase" aria-hidden="true">
          <div className="setup-collage">
            <img className="setup-art setup-art-lamp" src={lampArt} alt="" />
            <img className="setup-art setup-art-planter" src={planterArt} alt="" />
            <img className="setup-art setup-art-camera" src={cameraArt} alt="" />
          </div>
          <p className="setup-caption">
            <b>From plain words to print-ready 3MF</b>
            Materialize 3D checks the shape and its sizes before you open Bambu Studio.
          </p>
        </div>
        <div className="setup-pane">
          <section className="setup-pane-inner" aria-label={name}>
            {error}
            {reopened && (
              <div className="setup-reopen-bar">
                <button type="button" className="setup-back-link" onClick={() => void back()}>
                  Back
                </button>
              </div>
            )}
            {numbered && !reopened && (
              <ol className="setup-step-bar">
                {NUMBERED.map((entry, index) => (
                  <li key={entry.step} aria-current={entry.step === step ? 'step' : undefined}>
                    <span>{index + 1}</span>
                    {entry.name}
                  </li>
                ))}
              </ol>
            )}
            <Screen next={next} back={back} reopened={reopened} {...shared} />
          </section>
        </div>
      </main>
    </>
  )
}

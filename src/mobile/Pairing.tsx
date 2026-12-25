import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { cancel, checkPermissions, Format, openAppSettings, requestPermissions, scan } from '@tauri-apps/plugin-barcode-scanner'
import mark from '../assets/brand/mark-small-32.svg'
import ModelView from '../studio/ModelView'
import { BRACKET_URL } from './demo'
import { BackIcon, CloseIcon, MacIcon } from './icons'
import { deviceName } from './live'
import { readQrPicture } from './qr'
import { errorText, pairing, type Computer } from './remote'

const steps = [
  ['Connect both devices', 'Tailscale links them privately. Sign in to the same account on both.'],
  ['Open Materialize 3D on your Mac', 'In Settings, select Phone and tablet. Look for Pair a device.'],
  ['Find the square code', 'It works once for 5 minutes. Choose New code if it has expired.'],
]
const help = [
  ['Check your Mac', 'Open Materialize 3D on a Mac with Apple silicon. Leave it open.'],
  ['Install Tailscale on both devices', 'Get it from the App Store and sign in on both devices with the same account.'],
  ['Let this device reach your Mac', 'If Pair a device shows a line to run, copy it into Terminal on your Mac and press Return. This one-time step lets devices on your Tailscale network reach Materialize 3D. Go back and choose Check again.'],
  ['Still no code?', 'Quit Materialize 3D on your Mac, then open it again.'],
]

const failures = {
  denied: ['Camera access is off', 'Allow camera access for Materialize 3D in Settings, or choose a picture of the pairing code from Photos.'],
  noCamera: ['No camera available', 'Choose a picture of the pairing code from Photos. The whole code needs to be visible.'],
  noCode: ['No code in this picture', 'Choose a clear picture showing the whole pairing code, or scan the code on your Mac with the camera.'],
  invalid: ['This isn’t a pairing code', 'On your Mac, open Materialize 3D. In Settings, select Phone and tablet. Scan the square code under Pair a device.'],
  codeRefused: ['This code didn’t work', 'It may have expired or been used. On your Mac, open Settings, then Phone and tablet. Choose New code and scan it within 5 minutes.'],
  unreachable: ['Can’t reach your Mac', 'Check that both devices are on the same Tailscale network and the Mac app is open. Then get a new pairing code.'],
  keychain: ['Couldn’t save the pairing', 'The Keychain on this device wouldn’t save the pairing. Unlock your device, then choose New code on your Mac and try again.'],
}

const progress = { reading: 'Reading the picture', connecting: 'Connecting to your Mac', cancelling: 'Stopping the pairing' }

type Failure = keyof typeof failures
type Step =
  | { kind: 'welcome' | 'pair' | 'scan' | 'reading' | 'connecting' | 'cancelling' }
  | { kind: 'help'; from: 'pair' | 'unreachable' }
  | { kind: 'failure'; reason: Failure }
  | { kind: 'other'; message: string }

function failure(err: unknown): Step {
  if (typeof err === 'object' && err !== null && 'kind' in err) {
    const reason = err.kind
    if (reason === 'invalid' || reason === 'codeRefused' || reason === 'unreachable' || reason === 'keychain') return { kind: 'failure', reason }
  }
  // The iOS scanner reports missing hardware only in its message.
  const message = errorText(err)
  if (message === 'No camera available on this device (e.g., iOS Simulator)') return { kind: 'failure', reason: 'noCamera' }
  return { kind: 'other', message }
}

/**
 * The one try at pairing that may still change the screen. `sent` is Rust's number for it, set just before its code goes
 * to Rust, so a tap in that same instant still cancels it, whether or not the screen has drawn it yet.
 */
type Attempt = { sent?: number }

type Props = { savedError: string | null; onDemo: () => void; onPaired: (computer: Computer) => void }

export default function Pairing({ savedError, onDemo, onPaired }: Props) {
  const [step, setStep] = useState<Step>({ kind: 'welcome' })
  const panel = useRef<HTMLElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const focus = useRef<string | null>(null)
  const source = useRef<'scan' | 'photo'>('scan')
  // Native permission prompts and photo reads can outlive the screen that started them.
  const attempt = useRef<Attempt>({})
  const [macMayList, setMacMayList] = useState(false)
  const camera = useRef(false)
  const stopping = useRef<Promise<void> | null>(null)
  // A Cancel on its way to Rust, answering whether the phone turned out to be paired. Nothing new begins until it has.
  const cancelling = useRef<Promise<boolean> | null>(null)

  useLayoutEffect(() => {
    const page = panel.current!
    page.scrollTop = 0
    const target = focus.current ? page.querySelector<HTMLElement>(`[data-action="${focus.current}"]`) : null
    focus.current = null
    if (target) target.focus()
    else page.querySelector('h1')?.focus({ preventScroll: true })
  }, [step])

  // Whatever is still on its way belongs to a screen that is gone, and the camera must not stay on behind the next one.
  useEffect(() => () => {
    attempt.current = {}
    // There is no screen left to say that closing failed.
    if (camera.current) void cancel().catch(console.error)
  }, [])

  function instructions(action: 'scan' | 'photo' | 'help') {
    focus.current = action
    setStep({ kind: 'pair' })
  }

  function stopScan() {
    const mine: Attempt = (attempt.current = {})
    if (camera.current) {
      camera.current = false
      stopping.current = cancel().catch((err) => {
        if (attempt.current === mine) setStep(failure(err))
      })
    }
    instructions('scan')
  }

  // Only Rust knows whether a code on its way was saved, or ever left this device.
  async function stopPairing(sent: number) {
    try {
      const { computer, codeSent } = await pairing.cancel(sent)
      if (computer) {
        onPaired(computer)
        return true
      }
      if (codeSent) setMacMayList(true)
      instructions(source.current)
    } catch (err) {
      setStep(failure(err))
    }
    return false
  }

  function cancelPairing(sent: number) {
    attempt.current = {}
    setStep({ kind: 'cancelling' })
    cancelling.current = stopPairing(sent).finally(() => {
      cancelling.current = null
    })
  }

  function back() {
    if (cancelling.current) return
    if (attempt.current.sent !== undefined) return cancelPairing(attempt.current.sent)
    if (step.kind === 'welcome') return
    if (step.kind === 'pair') {
      focus.current = 'pair'
      return setStep({ kind: 'welcome' })
    }
    if (step.kind === 'help') {
      if (step.from === 'pair') return instructions('help')
      focus.current = 'help'
      return setStep({ kind: 'failure', reason: 'unreachable' })
    }
    if (step.kind === 'scan') return stopScan()
    attempt.current = {}
    instructions(source.current)
  }

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') back()
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  })

  async function read(photo?: File) {
    // A picture chosen while a pairing is stopping waits, and is dropped only if the phone turned out to be paired.
    if (cancelling.current) {
      if (await cancelling.current) return
    } else if (step.kind === 'reading' || step.kind === 'connecting') return
    const mine: Attempt = (attempt.current = {})
    source.current = photo ? 'photo' : 'scan'
    setStep({ kind: photo ? 'reading' : 'scan' })
    try {
      let link: string | null
      if (photo) {
        link = await readQrPicture(photo)
      } else {
        await stopping.current
        if (attempt.current !== mine) return
        const state = await checkPermissions()
        if (attempt.current !== mine) return
        const allowed = state === 'granted' || (state === 'prompt' && (await requestPermissions()) === 'granted')
        if (attempt.current !== mine) return
        if (!allowed) return setStep({ kind: 'failure', reason: 'denied' })
        camera.current = true
        link = (await scan({ windowed: true, formats: [Format.QRCode] })).content
      }
      if (attempt.current !== mine) return
      camera.current = false
      // Null is a picture with no code. A code with nothing in it is a wrong code.
      if (!link) return setStep({ kind: 'failure', reason: link === null ? 'noCode' : 'invalid' })
      const sent = await pairing.attempt()
      if (attempt.current !== mine) return
      mine.sent = sent
      setStep({ kind: 'connecting' })
      const computer = await pairing.pair(link, deviceName(), sent)
      if (attempt.current === mine) onPaired(computer)
    } catch (err) {
      if (attempt.current !== mine) return
      camera.current = false
      mine.sent = undefined
      setStep(failure(err))
    }
  }

  function choosePhoto() {
    // Stop accepting camera results before presenting Photos, even if the person dismisses the picker.
    if (step.kind === 'scan') back()
    picker.current?.click()
  }

  async function settings() {
    const mine = attempt.current
    try {
      await openAppSettings()
    } catch (err) {
      if (attempt.current === mine) setStep(failure(err))
    }
  }

  const reason = step.kind === 'failure' ? step.reason : null
  const scanning = step.kind === 'scan'
  const busy = step.kind === 'connecting' || step.kind === 'reading'
  const title = step.kind === 'help' ? 'Pairing help' : scanning ? 'Scan pairing code' : 'Pair your Mac'
  const helpButton = (from: 'pair' | 'unreachable') => (
    <button data-action="help" className={from === 'pair' ? 'mobile-link' : 'mobile-secondary'} onClick={() => setStep({ kind: 'help', from })}>
      {from === 'pair' ? 'Get help finding the code' : 'Get pairing help'}
    </button>
  )
  const photosFirst = reason === 'denied' || reason === 'noCamera' || reason === 'noCode'
  const photoButton = (
    <button data-action="photo" className={photosFirst ? 'mobile-primary' : 'mobile-secondary'} onClick={choosePhoto}>
      <PhotoIcon />{reason === 'noCode' ? 'Choose another picture' : 'Choose code from Photos'}
    </button>
  )
  const scanButton = (
    <button data-action="scan" className={photosFirst ? 'mobile-secondary' : 'mobile-primary'} onClick={() => read()}>
      <ScanIcon />{reason === 'codeRefused' ? 'Scan new code' : 'Scan pairing code'}
    </button>
  )
  const returnButton = (
    <button className="mobile-primary" onClick={() => instructions(step.kind === 'help' && step.from === 'pair' ? 'help' : source.current)}>
      Return to pairing
    </button>
  )

  function actions() {
    if (step.kind === 'cancelling') return null
    if (scanning) return photoButton
    if (busy) return <button className="mobile-secondary" onClick={back}>Cancel</button>
    if (reason === 'denied') return <>{photoButton}<button className="mobile-secondary" onClick={settings}>Open device settings</button></>
    if (reason === 'noCamera') return <>{photoButton}<button className="mobile-secondary" onClick={back}>Return to pairing</button></>
    if (reason === 'noCode') return <>{photoButton}{scanButton}</>
    if (reason === 'unreachable') return <>{returnButton}{helpButton('unreachable')}</>
    if (step.kind === 'help' || reason === 'keychain' || step.kind === 'other') return returnButton
    return <>{scanButton}{photoButton}</>
  }

  return (
    <section ref={panel} className={scanning ? 'mobile-scan' : 'mobile-pair'} data-step={step.kind}>
      {step.kind === 'welcome' ? (
        <Welcome savedError={savedError} onDemo={onDemo} onStart={() => setStep({ kind: 'pair' })} />
      ) : (
        <>
          <header className="design-bar">
            {step.kind !== 'cancelling' && <button aria-label={scanning ? 'Close' : 'Back'} onClick={back}>{scanning ? <CloseIcon /> : <BackIcon />}</button>}
            {scanning ? <h1 tabIndex={-1}>{title}</h1> : <strong>{title}</strong>}
          </header>
          <Content step={step} helpButton={helpButton('pair')} macMayList={macMayList} />
          <div className="pair-actions">{actions()}</div>
        </>
      )}
      <input ref={picker} type="file" accept="image/*" className="mobile-picker" data-testid="picture-input" tabIndex={-1} aria-hidden
        onChange={(event) => {
          const photo = event.target.files?.[0]
          event.target.value = ''
          if (photo) void read(photo)
        }}
      />
    </section>
  )
}

function Content({ step, helpButton, macMayList }: { step: Step; helpButton: ReactNode; macMayList: boolean }) {
  switch (step.kind) {
    case 'scan':
      return (
        <div className="scan-guide">
          <p>Fit the code inside the square.</p>
          <div className="scan-square" />
          <p>Keep your Mac screen in view.</p>
        </div>
      )
    case 'reading':
    case 'connecting':
    case 'cancelling':
      return (
        <div className="pair-progress">
          <h1 tabIndex={-1}>{progress[step.kind]}</h1>
          {step.kind === 'connecting' && <p>Keep Materialize 3D open on your Mac while it checks the pairing code.</p>}
        </div>
      )
    case 'pair':
    case 'help':
      return (
        <div className="pair-steps">
          <h1 tabIndex={-1}>{step.kind === 'pair' ? 'Show the pairing code' : 'Can’t see a code?'}</h1>
          {step.kind === 'pair' && macMayList && (
            <p className="pair-listed" role="alert">
              Your Mac may list this {deviceName()}. In Settings on your Mac, select Phone and tablet, choose Forget beside it, then New code.
            </p>
          )}
          <ol role="list">
            {(step.kind === 'pair' ? steps : help).map(([label, detail], index) => (
              <li key={label}>
                <span aria-hidden>{index + 1}</span>
                <div><strong>{label}</strong><p>{detail}</p></div>
              </li>
            ))}
          </ol>
          {step.kind === 'pair' && helpButton}
        </div>
      )
    case 'failure':
    case 'other': {
      const [title, detail] = step.kind === 'failure' ? failures[step.reason] : ['Couldn’t pair your Mac', step.message]
      return (
        <div className="pair-failure">
          <FailureIcon reason={step.kind === 'failure' ? step.reason : null} />
          <h1 tabIndex={-1}>{title}</h1>
          <p role="alert">{detail}</p>
        </div>
      )
    }
  }
}

function FailureIcon({ reason }: { reason: Failure | null }) {
  if (reason === 'unreachable') return <MacIcon />
  if (reason === 'noCode') return <PhotoIcon />
  if (reason !== 'denied' && reason !== 'noCamera') return <ScanIcon />
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M1 1L19 19M6 6H3Q1 6 1 8V15Q1 17 3 17H16M8 3H12L14 6H17Q19 6 19 8V13M7 10A3 3 0 0 0 11 14" />
    </svg>
  )
}

function Welcome({ savedError, onDemo, onStart }: Omit<Props, 'onPaired'> & { onStart: () => void }) {
  return (
    <>
      <div className="welcome-example">
        <strong><img src={mark} width="32" height="32" alt="" />Materialize 3D</strong>
        <ModelView url={BRACKET_URL} ext="stl" mobile={{ full: false, tools: () => null }} />
      </div>
      <div className="welcome-copy">
        <h1 tabIndex={-1}>Design a 3D print from your {deviceName() === 'iPad' ? 'iPad' : 'phone'}.</h1>
        <p>Start a design on your Mac. It builds the model and prepares a print file. Turn the model and ask for changes here.</p>
        <p className="welcome-needs"><MacIcon />Needs your Mac and the Tailscale app.</p>
        {savedError && <p className="mobile-error" role="alert">{savedError}</p>}
        <div className="pair-actions">
          <button className="mobile-primary" data-action="pair" onClick={onStart}><ScanIcon />Pair your Mac</button>
          <button className="mobile-secondary" onClick={onDemo}>
            <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden><path fill="none" stroke="currentColor" strokeWidth="1.6" d="M4 3Q4 1 6 2L18 10 6 18Q4 19 4 17Z" /></svg>
            Try a demo
          </button>
        </div>
      </div>
    </>
  )
}

const ScanIcon = () => (
  <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
    <path d="M2 7V4Q2 2 4 2H7M13 2H16Q18 2 18 4V7M18 13V16Q18 18 16 18H13M7 18H4Q2 18 2 16V13M6 10H14" />
  </svg>
)
const PhotoIcon = () => (
  <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
    <rect x="2" y="2" width="16" height="16" rx="2" /><circle cx="7" cy="7" r="1.5" /><path d="M3 17L12 8 18 14" />
  </svg>
)

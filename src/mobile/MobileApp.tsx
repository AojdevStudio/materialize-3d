import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { cancel, checkPermissions, Format, requestPermissions, scan } from '@tauri-apps/plugin-barcode-scanner'
import { useWindowTheme } from '../studio/theme'
import ChatScreen from './ChatScreen'
import { errorText, pairing, runOn, type Computer } from './remote'
import { DEMO_COMPUTER, demoDevice } from './demo'
import { deviceName, SessionContext, type Session } from './live'
import { dropKeptChats, PairedComputer } from './paired'
import { readQrPicture } from './qr'
import '../studio/studio.css'
import './mobile.css'

/**
 * The pairing screen's steps. One code is read and redeemed at a time, so a second scan or picture cannot race it.
 * `scanning` makes the window see-through over the native camera, with only Cancel on it.
 */
type PairStep = 'idle' | 'reading' | 'scanning' | 'redeeming'
/** `demo` runs the paired screens on the demo's sample computer (`demo.ts`) rather than the phone. */
type Screen = { kind: 'loading' } | { kind: 'unpaired'; step: PairStep } | { kind: 'paired'; computer: Computer; demo: boolean }

/** The text of the QR code the camera sees, once the person allows the camera. A Cancel while iOS asks starts no scan. */
async function scanCode(cancelled: () => boolean): Promise<string | null> {
  const granted = (await checkPermissions()) === 'granted'
  if (cancelled()) return null
  const allowed = granted || (await requestPermissions()) === 'granted'
  if (!allowed) throw new Error('Materialize 3D needs the camera to scan the code. Allow the camera in Settings, or choose a picture of the code.')
  if (cancelled()) return null
  return (await scan({ windowed: true, formats: [Format.QRCode] })).content
}

export default function MobileApp() {
  useWindowTheme()
  const [screen, setScreen] = useState<Screen>({ kind: 'loading' })
  const [error, setError] = useState<string | null>(null)
  const busy = useRef(false)
  const cancelled = useRef(false)

  useEffect(() => {
    pairing.current().then(
      (computer) => {
        if (computer) return showPaired(computer, false)
        dropKeptChats()
        setScreen({ kind: 'unpaired', step: 'idle' })
      },
      (err) => {
        setScreen({ kind: 'unpaired', step: 'idle' })
        setError(errorText(err))
      },
    )
  }, [])

  /**
   * Shows the paired screens on their device: the phone for a real pairing, a fresh sample for the demo. The device is
   * picked with the screen, so no later step can hand it to the wrong one. It stays in place after the screens go,
   * which leaves the calls they make on the way out on the device they ran on. The pairing screen uses none.
   */
  const showPaired = (computer: Computer, demo: boolean) => {
    runOn(demo ? demoDevice() : null)
    setScreen({ kind: 'paired', computer, demo })
  }

  /** Reads a link with `read`, then redeems it. A read already under way makes this a no-op. */
  const pairFrom = async (step: 'reading' | 'scanning', read: () => Promise<string | null>) => {
    if (busy.current) return
    busy.current = true
    cancelled.current = false
    setError(null)
    setScreen({ kind: 'unpaired', step })
    try {
      const link = await read()
      // A Cancel during the read wins: a late result redeems nothing.
      if (cancelled.current) return setScreen({ kind: 'unpaired', step: 'idle' })
      if (link === null) throw new Error('No pairing code was found in that picture.')
      setScreen({ kind: 'unpaired', step: 'redeeming' })
      showPaired(await pairing.pair(link, deviceName()), false)
    } catch (err) {
      setScreen({ kind: 'unpaired', step: 'idle' })
      if (!cancelled.current) setError(errorText(err))
    } finally {
      busy.current = false
    }
  }

  /** Starts the demo. The pairing screen offers it only while no code is being read, so it never races a pairing. */
  const startDemo = () => {
    setError(null)
    showPaired(DEMO_COMPUTER, true)
  }

  const stopScan = () => {
    cancelled.current = true
    void cancel()
  }

  return (
    <main className={screen.kind === 'unpaired' && screen.step === 'scanning' ? 'mobile mobile-scanning' : 'mobile'}>
      {screen.kind === 'unpaired' && screen.step === 'scanning' && (
        <div className="mobile-scan">
          <p>Point the camera at the code on your computer.</p>
          <button type="button" className="mobile-primary" onClick={stopScan}>
            Cancel
          </button>
        </div>
      )}
      {screen.kind === 'unpaired' && screen.step !== 'scanning' && (
        <Pair
          step={screen.step}
          onScan={() => pairFrom('scanning', () => scanCode(() => cancelled.current))}
          onPicture={(picture) => pairFrom('reading', () => readQrPicture(picture))}
          onDemo={startDemo}
        />
      )}
      {screen.kind === 'paired' && (
        <Paired computer={screen.computer} demo={screen.demo} onForgot={() => setScreen({ kind: 'unpaired', step: 'idle' })} />
      )}
      {error && <p className="mobile-error" role="alert">{error}</p>}
    </main>
  )
}

function Pair({ step, onScan, onPicture, onDemo }: { step: PairStep; onScan: () => void; onPicture: (picture: File) => void; onDemo: () => void }) {
  const busy = step !== 'idle'
  // A real button opens the native chooser, so the photo path is reachable by keyboard too.
  const picker = useRef<HTMLInputElement>(null)
  return (
    <section className="mobile-pair">
      <h1>Pair with your computer</h1>
      <p>On your computer, open Materialize 3D and show the pairing code. Both devices need Tailscale on.</p>
      <button type="button" className="mobile-primary" disabled={busy} onClick={onScan}>
        {busy ? 'Pairing' : 'Scan the code'}
      </button>
      <button type="button" className="mobile-secondary" disabled={busy} onClick={() => picker.current?.click()}>
        Choose a picture of the code
      </button>
      <button type="button" className="mobile-link" disabled={busy} onClick={onDemo}>
        Try a demo
      </button>
      <input
        ref={picker}
        type="file"
        accept="image/*"
        className="mobile-picker"
        data-testid="picture-input"
        tabIndex={-1}
        aria-hidden
        disabled={busy}
        onChange={(event) => {
          const picture = event.target.files?.[0]
          event.target.value = ''
          if (picture) onPicture(picture)
        }}
      />
    </section>
  )
}

/** The paired computer's screens: its chat list, or one chat. `PairedComputer` owns what they show and every write. */
function Paired({ computer, demo, onForgot }: { computer: Computer; demo: boolean; onForgot: () => void }) {
  const [paired] = useState(() => new PairedComputer(computer, onForgot, flushSync))
  const { chats, link, sends, reconnects, held, error, forgetError } = useSyncExternalStore(paired.subscribe, paired.view)
  const [openId, setOpenId] = useState<string | null>(null)
  useEffect(() => paired.watch(), [paired])

  // The list reads the computer again each time it shows, after a chat or Refresh, so a chat made on the computer
  // meanwhile appears. Read at once and on each return to the list, not on opening a chat, whose extra read would drop
  // a reconnect's. Each time the link comes up, the reconnect reads the list itself, so a list that failed while the
  // computer was away comes back, with one read only.
  // The list shows whenever no chat does, including when a list read dropped the chat that was open.
  const onList = chats?.some((chat) => chat.id === openId) !== true
  useEffect(() => {
    if (onList) paired.retry()
  }, [paired, onList])

  const session = useMemo<Session>(
    () => ({ link, sends, reconnects, listen: paired.listen, sender: paired.sender }),
    [paired, link, sends, reconnects],
  )

  // Leaving the demo forgets its sample computer, so it closes the way Forget does and leaves nothing behind.
  const banner = demo && (
    <p className="mobile-demo" role="status">
      Demo with sample chats. Nothing here reaches a computer.{' '}
      <button type="button" className="mobile-link" onClick={paired.forget}>
        Leave demo
      </button>
    </p>
  )

  const open = chats?.find((chat) => chat.id === openId)
  if (open !== undefined)
    return (
      <SessionContext.Provider value={session}>
        {banner}
        <ChatScreen
          chat={open}
          writing={held}
          confirmed={paired.confirmed}
          onPick={(change) => paired.pick(open.id, change)}
          onBack={() => setOpenId(null)}
        />
        {error && (
          <p className="mobile-error" role="alert">
            {error}{' '}
            <button type="button" className="mobile-link" onClick={paired.retry}>
              Try again
            </button>
          </p>
        )}
      </SessionContext.Provider>
    )
  return (
    <section className="mobile-chats">
      {banner}
      <header className="mobile-bar">
        <h1>{computer.name}</h1>
        <button type="button" className="mobile-link" onClick={paired.retry}>
          Refresh
        </button>
        <button type="button" className="mobile-link" onClick={paired.forget}>
          Forget
        </button>
      </header>
      {forgetError && (
        <p className="mobile-error" role="alert">
          {forgetError}
        </p>
      )}
      {error && (
        <p className="mobile-error">
          {error}{' '}
          <button type="button" className="mobile-link" onClick={paired.retry}>
            Try again
          </button>
        </p>
      )}
      {chats === null && !error && <p className="preview-note">{link === 'offline' ? 'Computer not reachable' : 'Loading chats'}</p>}
      <ul>
        {chats?.map((chat) => (
          <li key={chat.id}>
            <button type="button" onClick={() => !paired.forgetting() && setOpenId(chat.id)}>
              {chat.title}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

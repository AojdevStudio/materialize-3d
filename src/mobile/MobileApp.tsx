import { Activity, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { cancel, checkPermissions, Format, requestPermissions, scan } from '@tauri-apps/plugin-barcode-scanner'
import { useTheme, useWindowTheme } from '../studio/theme'
import ChatScreen from './ChatScreen'
import DesignsScreen, { type Navigation } from './DesignsScreen'
import { errorText, pairing, runOn, type Computer } from './remote'
import { DEMO_COMPUTER, demoDevice } from './demo'
import { deviceName, SessionContext, type Session } from './live'
import { dropKeptChats, PairedComputer } from './paired'
import { readQrPicture } from './qr'
import { useScreen } from './screen'
import { analytics } from './usage'
import type { Screen as UsageScreen } from '../analytics/analytics'
import { ASK_TEXT, AskButtons, PrivacyLink, UsageSwitch, useConsent } from '../analytics/UsageViews'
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
  const sidebar = useScreen()
  const [screen, setScreen] = useState<Screen>({ kind: 'loading' })
  const [error, setError] = useState<string | null>(null)
  const busy = useRef(false)
  const cancelled = useRef(false)

  useEffect(() => {
    pairing.current().then(
      (computer) => {
        if (computer) {
          analytics.track({ name: 'app_opened' })
          return showPaired(computer, false)
        }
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
      analytics.track({ name: 'feature_used', feature: 'paired' })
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
          error={error}
          onScan={() => pairFrom('scanning', () => scanCode(() => cancelled.current))}
          onPicture={(picture) => pairFrom('reading', () => readQrPicture(picture))}
          onDemo={startDemo}
        />
      )}
      {screen.kind === 'paired' && (
        <Paired sidebar={sidebar} computer={screen.computer} demo={screen.demo} onForgot={() => setScreen({ kind: 'unpaired', step: 'idle' })} />
      )}
    </main>
  )
}

/** What to do, then the buttons that do it. A screen with a hinge puts one on each side of it (`mobile.css`). */
function Pair({ step, error, onScan, onPicture, onDemo }: { step: PairStep; error: string | null; onScan: () => void; onPicture: (picture: File) => void; onDemo: () => void }) {
  const busy = step !== 'idle'
  // A real button opens the native chooser, so the photo path is reachable by keyboard too.
  const picker = useRef<HTMLInputElement>(null)
  return (
    <section className="mobile-pair">
      <div>
        <h1>Pair with your computer</h1>
        <p>On your computer, open Materialize 3D and show the pairing code. Both devices need Tailscale on.</p>
      </div>
      <div className="mobile-pair-actions">
        <button type="button" className="mobile-primary" disabled={busy} onClick={onScan}>
          {busy ? 'Pairing' : 'Scan the code'}
        </button>
        <button type="button" className="mobile-secondary" disabled={busy} onClick={() => picker.current?.click()}>
          Choose a picture of the code
        </button>
        <button type="button" className="mobile-link" disabled={busy} onClick={onDemo}>
          Try a demo
        </button>
        {error && (
          <p className="mobile-error" role="alert">
            {error}
          </p>
        )}
      </div>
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

const tabScreens: Record<Navigation['tab'], UsageScreen | null> = { designs: 'chats', library: null, settings: 'settings' }

/**
 * `PairedComputer` owns what the tabs and open design show and every write. Only a real pairing tracks usage data.
 * The demo never does, and it never asks.
 */
function Paired({ computer, demo, sidebar, onForgot }: { computer: Computer; demo: boolean; sidebar: boolean; onForgot: () => void }) {
  // Each message the computer took is one event, counted where the computer takes it, not from a render.
  const [paired] = useState(
    () => new PairedComputer(computer, onForgot, flushSync, () => {
      if (!demo) analytics.track({ name: 'feature_used', feature: 'message_sent' })
    }),
  )
  const view = useSyncExternalStore(paired.subscribe, paired.view)
  const { chats, link, sends, reconnects, held, error, forgetError } = view
  const [nav, setNav] = useState<Navigation>({ tab: 'designs', open: null })
  const open = chats?.find((chat) => chat.id === nav.open?.id)
  const shown: UsageScreen | null = open ? 'chat' : tabScreens[nav.tab]
  const listTitle = useRef<HTMLHeadingElement>(null)
  const consent = useConsent(analytics)
  useEffect(() => paired.watch(), [paired])

  // The list reads the computer again each time it shows, after a chat or Refresh, so a chat made on the computer
  // meanwhile appears. Read at once and on each return to the list, not on opening a chat, whose extra read would drop
  // a reconnect's. Each time the link comes up, the reconnect reads the list itself, so a list that failed while the
  // computer was away comes back, with one read only.
  // The list shows whenever no chat does, including when a list read dropped the chat that was open.
  const onList = open === undefined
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

  useEffect(() => {
    if (!demo && shown) analytics.track({ name: 'screen_viewed', screen: shown })
  }, [demo, shown])

  const chat = open && (
    <SessionContext.Provider value={session}>
      <ChatScreen
        chat={open}
        demoBanner={banner}
        from={nav.tab === 'library' ? 'Library' : 'Designs'}
        side={nav.open?.side}
        writing={held}
        confirmed={paired.confirmed}
        onPick={(change) => paired.pick(open.id, change)}
        onBack={() => setNav({ tab: nav.tab, open: null })}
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
  const asking = onList && !demo && analytics.enabled && consent === 'pending'
  // Keep the list's scroll position and search while a design is open. Its timer can stop until Back.
  const designs = (
    <Activity mode={onList ? 'visible' : 'hidden'}>
      <DesignsScreen
        view={view}
        tab={nav.tab}
        demo={demo}
        sidebar={sidebar}
        inert={asking}
        title={listTitle}
        onTab={(tab) => setNav({ tab, open: null })}
        onOpen={(id, side = 'chat') => !paired.forgetting() && setNav({ tab: nav.tab === 'settings' ? 'designs' : nav.tab, open: { id, side } })}
        refresh={paired.retry}
      >
        {nav.tab === 'settings' && (
          <section className="mobile-settings">
            <h1>Settings</h1>
            <section aria-labelledby="mobile-look-title">
              <h2 id="mobile-look-title">Appearance</h2>
              <DarkSwitch />
            </section>
            {/* The demo changes nothing on the device, so the real choice is made outside it. */}
            {analytics.enabled && !demo && (
              <section aria-labelledby="mobile-usage-title">
                <h2 id="mobile-usage-title">Usage data</h2>
                <UsageSwitch id="mobile-usage" analytics={analytics} linkClass="mobile-link" />
              </section>
            )}
            {/* The demo has no Mac. Its banner leaves it. */}
            {!demo && (
              <section aria-labelledby="mobile-computer-title">
                <h2 id="mobile-computer-title">Paired Mac</h2>
                <div className="mobile-setting-row">
                  <span>{computer.name}</span>
                  <button type="button" className="mobile-link" onClick={paired.forget}>
                    Forget
                  </button>
                </div>
                {forgetError && (
                  <p className="mobile-error" role="alert">
                    {forgetError}
                  </p>
                )}
              </section>
            )}
          </section>
        )}
      </DesignsScreen>
    </Activity>
  )
  return (
    <>
      {banner}
      {designs}
      {chat}
      {asking && <UsageAsk onClosed={() => listTitle.current?.focus()} />}
    </>
  )
}

/** Light unless the person turns this on, as on the desktop. The choice stays on this device. */
function DarkSwitch() {
  const { theme, toggle } = useTheme()
  return (
    <div className="setup-switch">
      <input id="mobile-dark" type="checkbox" role="switch" checked={theme === 'dark'} onChange={toggle} />
      <label htmlFor="mobile-dark">Dark mode</label>
    </div>
  )
}

/**
 * The usage data ask, a sheet over the chat list. Focus moves into it, as the screen behind it is inert, and back to the
 * chat list once an answer closes it.
 */
function UsageAsk({ onClosed }: { onClosed: () => void }) {
  const sheet = useRef<HTMLElement>(null)
  useEffect(() => {
    sheet.current?.focus()
    return onClosed
  }, [])
  return (
    <div className="mobile-sheet-scrim">
      <section ref={sheet} tabIndex={-1} className="mobile-sheet" role="dialog" aria-modal="true" aria-labelledby="mobile-ask-title">
        <h2 id="mobile-ask-title">Help improve Materialize 3D?</h2>
        <p>{ASK_TEXT}</p>
        <div className="mobile-sheet-buttons">
          <AskButtons analytics={analytics} className="mobile-secondary" />
        </div>
        <p className="mobile-sheet-note">
          Change it any time in Settings. <PrivacyLink className="mobile-link" />
        </p>
      </section>
    </div>
  )
}

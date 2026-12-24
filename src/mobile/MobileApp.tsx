import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { cancel, checkPermissions, Format, requestPermissions, scan } from '@tauri-apps/plugin-barcode-scanner'
import { ago, groupOf } from '../studio/sidebarGroups'
import { useTheme, useWindowTheme } from '../studio/theme'
import ChatScreen from './ChatScreen'
import { BackIcon, RefreshIcon, SettingsIcon } from './icons'
import { errorText, pairing, runOn, type Computer } from './remote'
import { DEMO_COMPUTER, demoDevice } from './demo'
import { deviceName, SessionContext, type Session } from './live'
import { dropKeptChats, PairedComputer } from './paired'
import { readQrPicture } from './qr'
import { useScreen } from './screen'
import { analytics } from './usage'
import type { MobileChat } from '../../sidecar/src/protocol'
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
  useScreen()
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
        <Paired computer={screen.computer} demo={screen.demo} onForgot={() => setScreen({ kind: 'unpaired', step: 'idle' })} />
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

/**
 * The paired computer's screens: its chat list, one chat, or Settings. `PairedComputer` owns what they show and every
 * write. Only a real pairing tracks usage data. The demo never does, and it never asks.
 */
function Paired({ computer, demo, onForgot }: { computer: Computer; demo: boolean; onForgot: () => void }) {
  // Each message the computer took is one event, counted where the computer takes it, not from a render.
  const [paired] = useState(
    () => new PairedComputer(computer, onForgot, flushSync, () => {
      if (!demo) analytics.track({ name: 'feature_used', feature: 'message_sent' })
    }),
  )
  const { chats, link, sends, reconnects, held, error, forgetError } = useSyncExternalStore(paired.subscribe, paired.view)
  const [openId, setOpenId] = useState<string | null>(null)
  const [settings, setSettings] = useState(false)
  const listTitle = useRef<HTMLHeadingElement>(null)
  const consent = useConsent(analytics)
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
  const shown: UsageScreen = open !== undefined ? 'chat' : settings ? 'settings' : 'chats'
  useEffect(() => {
    if (!demo) analytics.track({ name: 'screen_viewed', screen: shown })
  }, [demo, shown])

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
  if (settings)
    return (
      <section className="mobile-settings">
        {banner}
        <header className="mobile-bar">
          <button type="button" className="mobile-link mobile-nav mobile-nav-top" onClick={() => setSettings(false)}>
            <BackIcon />
            Back
          </button>
          <h1>Settings</h1>
        </header>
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
        <section aria-labelledby="mobile-computer-title">
          <h2 id="mobile-computer-title">Computer</h2>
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
      </section>
    )
  // The ask takes the screen until it is answered: the controls behind it take no tap, focus, or key.
  const asking = !demo && analytics.enabled && consent === 'pending'
  return (
    <section className="mobile-chats">
      {banner}
      <header className="mobile-bar" inert={asking}>
        <h1 ref={listTitle} tabIndex={-1}>
          {computer.name}
        </h1>
        <div className="mobile-actions">
          <button type="button" className="mobile-link mobile-nav" onClick={paired.retry}>
            <RefreshIcon />
            Refresh
          </button>
          <button type="button" className="mobile-link mobile-nav" onClick={() => setSettings(true)}>
            <SettingsIcon />
            Settings
          </button>
        </div>
      </header>
      {/* A Forget that failed after the person left Settings still says so here. The device stays paired. */}
      {forgetError && (
        <p className="mobile-error" role="alert">
          {forgetError}
        </p>
      )}
      {error && (
        <p className="mobile-error" inert={asking}>
          {error}{' '}
          <button type="button" className="mobile-link" onClick={paired.retry}>
            Try again
          </button>
        </p>
      )}
      {chats === null && !error && <p className="preview-note">{link === 'offline' ? 'Computer not reachable' : 'Loading chats'}</p>}
      {chats?.length === 0 && <p className="preview-note">No chats yet. Start one on your computer, and it shows here.</p>}
      <ul inert={asking}>
        {chats?.map((chat) => (
          <li key={chat.id}>
            <button
              type="button"
              aria-labelledby={`chat-title-${chat.id}`}
              aria-describedby={`chat-about-${chat.id}`}
              onClick={() => !paired.forgetting() && setOpenId(chat.id)}
            >
              <span id={`chat-title-${chat.id}`} className="mobile-chat-name">
                {chat.title}
              </span>
              <span id={`chat-about-${chat.id}`} className="mobile-chat-about">
                {aboutChat(chat, Date.now())}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {/* Asked over the chat list of a real pairing until it is answered. The demo never asks. */}
      {asking && <UsageAsk onClosed={() => listTitle.current?.focus()} />}
    </section>
  )
}

/** A chat row's second line, in the desktop sidebar's words: where the chat stands, its parts, and its last activity. */
function aboutChat({ status }: MobileChat, now: number): string {
  const count = (n: number, thing: string) => (n === 0 ? null : `${n} ${thing}${n === 1 ? '' : 's'}`)
  const group = groupOf(status)
  const state = group === 'working' ? 'Working' : group === 'printed' ? 'Printed' : count(status.printFiles, 'print file')
  return [state, count(status.parts, 'part'), ago(status.lastMs, now)].filter((part) => part !== null).join(' · ')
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

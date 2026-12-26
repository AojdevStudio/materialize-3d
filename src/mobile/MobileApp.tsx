import { Activity, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import Pairing from './Pairing'
import { useTheme, useWindowTheme } from '../studio/theme'
import ChatScreen from './ChatScreen'
import DesignsScreen, { type Navigation } from './DesignsScreen'
import { errorText, pairing, runOn, type Computer } from './remote'
import { DEMO_COMPUTER, demoDevice } from './demo'
import { SessionContext, type Session } from './live'
import { dropKeptChats, PairedComputer } from './paired'
import { useScreen } from './screen'
import { analytics } from './usage'
import type { Screen as UsageScreen } from '../analytics/analytics'
import { ASK_TEXT, AskButtons, PrivacyLink, UsageSwitch, useConsent } from '../analytics/UsageViews'
import '../studio/studio.css'
import './mobile.css'

type Screen = { kind: 'loading' } | { kind: 'unpaired' } | { kind: 'paired'; computer: Computer; demo: boolean }

export default function MobileApp() {
  useWindowTheme()
  const sidebar = useScreen()
  const [screen, setScreen] = useState<Screen>({ kind: 'loading' })
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    pairing.current().then(
      (computer) => {
        if (computer) {
          analytics.track({ name: 'app_opened' })
          return showPaired(computer, false)
        }
        dropKeptChats()
        setScreen({ kind: 'unpaired' })
      },
      (err) => {
        setScreen({ kind: 'unpaired' })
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

  return (
    <main className="mobile">
      {screen.kind === 'unpaired' && (
        <Pairing
          savedError={error}
          onDemo={() => showPaired(DEMO_COMPUTER, true)}
          onPaired={(computer) => {
            setError(null)
            showPaired(computer, false)
            analytics.track({ name: 'feature_used', feature: 'paired' })
          }}
        />
      )}
      {screen.kind === 'paired' && (
        <Paired sidebar={sidebar} computer={screen.computer} demo={screen.demo} onForgot={() => setScreen({ kind: 'unpaired' })} />
      )}
    </main>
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

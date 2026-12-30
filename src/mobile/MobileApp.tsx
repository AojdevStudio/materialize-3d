import { Activity, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { START } from '../../sidecar/src/protocol'
import { flushSync } from 'react-dom'
import Pairing from './Pairing'
import { useAppearance, type Appearance } from './appearance'
import { DemoBanner } from './DemoGuide'
import Settings from './Settings'
import ChatScreen from './ChatScreen'
import DesignsScreen, { type Navigation } from './DesignsScreen'
import { errorText, pairing, runOn, type Computer } from './remote'
import { DEMO_COMPUTER, demoDevice } from './demo'
import { SessionContext, type Session } from './live'
import { dropKeptChats, PairedComputer } from './paired'
import { useScreen } from './screen'
import { analytics } from './usage'
import type { Screen as UsageScreen } from '../analytics/analytics'
import { ASK_TEXT, AskButtons, PrivacyLink, useConsent } from '../analytics/UsageViews'
import '../studio/studio.css'
import './mobile.css'

type Screen = { kind: 'loading' } | { kind: 'unpaired'; startPairing?: boolean } | { kind: 'paired'; computer: Computer; demo: boolean; resets: number }

export default function MobileApp() {
  const sidebar = useScreen()
  const [screen, setScreen] = useState<Screen>({ kind: 'loading' })
  const appearance = useAppearance(screen.kind === 'paired' && screen.demo)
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
  const showPaired = (computer: Computer, demo: boolean, resets = 0) => {
    runOn(demo ? demoDevice() : null)
    setScreen({ kind: 'paired', computer, demo, resets })
  }

  return (
    <main className="mobile">
      {screen.kind === 'unpaired' && (
        <Pairing
          savedError={error}
          startPairing={screen.startPairing}
          onDemo={() => showPaired(DEMO_COMPUTER, true)}
          onPaired={(computer) => {
            setError(null)
            showPaired(computer, false)
            analytics.track({ name: 'feature_used', feature: 'paired' })
          }}
        />
      )}
      {screen.kind === 'paired' && (
        <Paired key={screen.resets} reset={screen.resets > 0}
          sidebar={sidebar} computer={screen.computer} demo={screen.demo} appearance={appearance}
          onForgot={(next) => next === 'reset'
            ? showPaired(DEMO_COMPUTER, true, screen.resets + 1)
            : setScreen({ kind: 'unpaired', startPairing: next === 'pair' })} />
      )}
    </main>
  )
}

const tabScreens: Record<Navigation['tab'], UsageScreen | null> = { designs: 'chats', library: null, settings: 'settings' }

/** What shows once the computer is forgotten: the welcome screen, pairing, or the demo again with fresh samples. */
type AfterForget = 'welcome' | 'pair' | 'reset'

/**
 * `PairedComputer` owns what the tabs and open design show and every write. Only a real pairing tracks usage data.
 * The demo never does, and it never asks.
 */
function Paired({ computer, demo, sidebar, appearance, onForgot, reset }: {
  reset: boolean
  computer: Computer
  demo: boolean
  sidebar: boolean
  appearance: Appearance
  onForgot: (next: AfterForget) => void
}) {
  const [notice, setNotice] = useState(reset)
  const [browse, setBrowse] = useState(0)
  const afterForget = useRef<AfterForget>('welcome')
  // Each message the computer took is one event, counted where the computer takes it, not from a render.
  const [paired] = useState(
    () => new PairedComputer(computer, () => onForgot(afterForget.current), flushSync, () => {
      if (!demo) analytics.track({ name: 'feature_used', feature: 'message_sent' })
    }),
  )
  const view = useSyncExternalStore(paired.subscribe, paired.view)
  const { chats, link, sends, reconnects, held, error } = view
  const [nav, setNav] = useState<Navigation>({ tab: 'designs', open: null })
  const open = chats?.find((chat) => chat.id === nav.open?.id) ?? (view.opening?.id === nav.open?.id ? view.opening : undefined)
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

  // Leaving or resetting the demo forgets its sample computer, so it closes the way Forget does and leaves nothing
  // behind: a photo still being read or a reply on its way reaches neither the fresh samples nor a real computer.
  const endDemo = (next: AfterForget) => {
    afterForget.current = next
    void paired.forget()
  }
  const banner = demo && (
    <p className="mobile-demo" role="status">
      Demo · Resets on exit{' '}
      <button type="button" className="mobile-link" onClick={() => endDemo('welcome')}>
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
      <DesignsScreen key={browse}
        view={view}
        tab={nav.tab}
        sidebar={sidebar}
        inert={asking}
        title={listTitle}
        onTab={(tab) => {
          setNotice(false)
          setNav({ tab, open: null })
        }}
        notice={notice ? 'Sample designs reset.' : undefined}
        onOpen={(id, side = 'chat') => !paired.forgetting() && setNav({ tab: nav.tab === 'settings' ? 'designs' : nav.tab, open: { id, side } })}
        refresh={paired.retry}
        mac={computer.name}
        start={demo || paired.forgetting() ? undefined : () => paired.sender(START)}
      >
        {nav.tab === 'settings' && (
          <Settings
            appearance={appearance}
            access={demo ? {
              kind: 'demo',
              designs: () => {
                // Leave any search or filter behind so the guide always opens all four samples.
                setBrowse((n) => n + 1)
                setNav({ tab: 'designs', open: null })
              },
              reset: () => endDemo('reset'),
              pair: () => endDemo('pair'),
            } : { kind: 'paired', name: computer.name, view, check: paired.retry, forget: paired.forget, forgetting: paired.forgetting() }}
          />
        )}
      </DesignsScreen>
    </Activity>
  )
  return (
    <DemoBanner.Provider value={banner}>
      {banner}
      {designs}
      {chat}
      {asking && <UsageAsk onClosed={() => listTitle.current?.focus()} />}
    </DemoBanner.Provider>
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

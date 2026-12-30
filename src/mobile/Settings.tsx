import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { version } from '../../package.json'
import { PrivacyLink, useConsent } from '../analytics/UsageViews'
import mark from '../assets/brand/mark-small-32.svg'
import type { Appearance } from './appearance'
import { BackIcon, CheckIcon, Icon, MacIcon, NextIcon, RefreshIcon } from './icons'
import { deviceName } from './live'
import type { PairedView } from './paired'
import PairingSteps from './PairingSteps'
import { analytics } from './usage'
import { DemoGuide } from './DemoGuide'
import Policy from './Policy'
import { NO_ANSWER } from './remote'

type Mac = { kind: 'paired'; name: string; view: PairedView; check: () => void; forget: () => void; forgetting: boolean }
type Access = Mac | { kind: 'demo'; pair: () => void; designs: () => void; reset: () => void } | { kind: 'welcome'; back: () => void }
const titles = {
  settings: 'Settings', guide: 'Demo guide', mac: 'Paired Mac', forget: 'Forget this Mac?', pairing: 'Pairing help',
  appearance: 'Appearance', privacy: 'Privacy', policy: 'Privacy policy', help: 'Help', about: 'About',
}
type Page = keyof typeof titles
const link = { connected: 'Connected', connecting: 'Connecting', offline: 'Offline' }
const moon = <Icon><path d="M17.5 12A8 8 0 0 1 8 2.5 7.7 7.7 0 1 0 17.5 12Z" /></Icon>
const shield = <Icon><path d="M10 2L3 5v5q0 5 7 8 7-3 7-8V5Z M7.5 10l2 2 3.5-4" /></Icon>
const question = <Icon><circle cx="10" cy="10" r="8" /><path d="M7.5 7.5a2.5 2.5 0 1 1 4 2L10 11v.5M10 14h.01" /></Icon>
const info = <Icon><circle cx="10" cy="10" r="8" /><path d="M10 9v5M10 6h.01" /></Icon>
const unlink = <Icon><path d="M8 5l1-1a5 5 0 0 1 7 7l-1 1M12 15l-1 1a5 5 0 0 1-7-7l1-1M2 5h2M5 2v2M15 16v2M16 15h2" /></Icon>

function Row({ icon, label, detail, to, onClick }: {
  icon: ReactNode; label: string; detail?: ReactNode; to?: Page; onClick: () => void
}) {
  const id = useId()
  return (
    <button className="setting-row" data-to={to} onClick={onClick} aria-labelledby={id} aria-describedby={detail ? id + '-detail' : undefined}>
      {icon}
      <span>
        <strong id={id}>{label}</strong>
        {detail && <span id={id + '-detail'}>{detail}</span>}
      </span>
      <NextIcon />
    </button>
  )
}

function appearanceLabels() {
  return { system: 'Match this ' + deviceName(), light: 'Light', dark: 'Dark' }
}

function AppearancePage({ choice, choose }: Appearance) {
  const labels = appearanceLabels()
  const icons = {
    system: <Icon><rect x="5" y="2" width="10" height="16" rx="2" /><path d="M10 15h.01" /></Icon>,
    light: <Icon><circle cx="10" cy="10" r="4" /><path d="M10 1v2M10 17v2M1 10h2M17 10h2M4 4l1 1M15 15l1 1M4 16l1-1M15 5l1-1" /></Icon>,
    dark: moon,
  }
  return (
    <div role="radiogroup" aria-label="Appearance">
      {(['system', 'light', 'dark'] as const).map((value) => (
        <label key={value} className="setting-row">
          <input type="radio" name="appearance" checked={value === choice} onChange={() => choose(value)} />
          {icons[value]}
          <strong>{labels[value]}</strong>
          {value === choice && <CheckIcon />}
        </label>
      ))}
    </div>
  )
}

function Privacy({ access, sharing, policy }: { access: Access; sharing: boolean; policy: () => void }) {
  if (access.kind === 'demo') return (
    <>
      <h2>Nothing leaves the demo</h2>
      <p>The sample designs and any replies you write reset when the demo closes. Your Mac and your real chats stay separate.</p>
      <h2>Usage data is off</h2>
      <p>After you pair a Mac, we ask once if you want to share it. It stays off unless you say yes.</p>
      <button className="mobile-secondary setting-end" data-to="policy" onClick={policy}>Read privacy policy</button>
    </>
  )
  return (
    <>
      <h2>Your designs</h2>
      <p>Messages and photos go to your Mac over your own Tailscale network when you tap {access.kind === 'paired' ? 'Start or Send reply' : 'Send'}. Your Mac sends them to the AI you chose. This device keeps the chat list and stores the pairing in the iOS Keychain.</p>
      <h2>Optional usage data</h2>
      {access.kind === 'paired' && analytics.enabled && (
        <label className="setting-switch">
          Share usage data
          <input type="checkbox" role="switch" checked={sharing} aria-describedby="usage-detail"
            onChange={(event) => analytics.choose(event.target.checked)} />
        </label>
      )}
      <p id="usage-detail">{analytics.enabled
        ? 'If you pick Share, PostHog receives the app version and which screens and features you use. The app never sends PostHog your messages, file names or personal data.'
        : 'This build sends no usage data.'}</p>
      <button className="mobile-secondary setting-end" data-to="policy" onClick={policy}>Read privacy policy</button>
    </>
  )
}

/** Lives as long as one spell without the link, so what a check found is gone by the next time the Mac goes away. */
function CheckConnection({ view, check }: Pick<Mac, 'view' | 'check'>) {
  /** The last read when a check began. The link comes back on its own, so a check only says what it found. */
  const [asked, setAsked] = useState<{ readMs: number | null }>()
  const found = !asked || view.reading ? null
    : view.readMs === asked.readMs ? NO_ANSWER
      : 'Your Mac answered. This device is connecting again.'
  return (
    <>
      <button className="mobile-secondary" disabled={view.reading} onClick={() => {
        setAsked({ readMs: view.readMs })
        check()
      }}>
        <RefreshIcon />{view.reading ? 'Checking' : 'Check connection'}
      </button>
      <p role="status">{view.error ? null : found}</p>
    </>
  )
}

function PairedMac({ mac, children }: { mac: Mac; children: ReactNode }) {
  const { view } = mac
  const heard = view.readMs === null ? null : new Date(view.readMs)
  return (
    <>
      <div className="setting-symbol"><MacIcon /></div>
      <h2>{mac.name}</h2>
      <p data-tone={view.link} role="status">{link[view.link]}</p>
      <p className="setting-detail">{heard
        ? `Last heard from at ${heard.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} on ${heard.toLocaleDateString()}`
        : 'No sync time available'}</p>
      <p>Leave Materialize 3D open on this Mac. You can pair one Mac at a time.</p>
      {view.link === 'offline' && <CheckConnection key={view.reconnects} view={view} check={mac.check} />}
      {view.error && <p className="mobile-error" role="alert">{view.error}</p>}
      {children}
    </>
  )
}

const answers = (paired: boolean) => [
  ['How do I change a model?', 'Open a design and write what to change. Add a photo if it helps.'],
  ['Where do I print?', 'Open the print file on your Mac. Check the model there before printing.'],
  ['Will I get an alert?', 'Not yet. Open Designs to see what changed.'],
  ['What if my Mac goes offline?', `You can browse the saved design list and write a reply. Tap ${paired ? 'Send reply' : 'Send'} when your Mac is back.`],
  ['How do I start a design?', paired
    ? 'Describe what you need. Your Mac builds the model and prepares a print file.'
    : 'Start a design on your Mac for now. Open it in Designs to ask for changes here.'],
]

export default function Settings({ access, appearance }: { access: Access; appearance?: Appearance }) {
  // Forget cannot be called back once it runs, so its page stays until it has ended, also after a look at another tab.
  const forgetting = access.kind === 'paired' && access.forgetting
  const [path, setPath] = useState<Page[]>(forgetting ? ['settings', 'mac', 'forget'] : [access.kind === 'welcome' ? 'help' : 'settings'])
  const page = path[path.length - 1]
  const panel = useRef<HTMLElement>(null)
  const restore = useRef<Page | null>(null)
  const sharing = useConsent(analytics) === 'granted' && analytics.enabled
  const open = (next: Page) => setPath([...path, next])
  function back() {
    if (forgetting) return
    if (path.length === 1) {
      if (access.kind === 'welcome') access.back()
      return
    }
    restore.current = page
    setPath(path.slice(0, -1))
  }
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') back()
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  })
  useLayoutEffect(() => {
    const screen = panel.current!
    const origin = restore.current && screen.querySelector<HTMLElement>(`[data-to="${restore.current}"]`)
    restore.current = null
    if (origin) origin.focus()
    else screen.querySelector('h1')?.focus({ preventScroll: true })
  }, [page])

  const row = (to: Page, icon: ReactNode, detail?: ReactNode, label = titles[to]) =>
    <Row {...{ to, icon, label, detail }} onClick={() => open(to)} />
  const pairing = row('pairing', question, 'Find the code on your Mac', 'Get pairing help')
  const title = page === 'help' && access.kind !== 'paired' ? 'Help and privacy' : titles[page]
  const failure = access.kind === 'paired' && access.view.forgetError
  const error = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => {
    if (failure) error.current?.scrollIntoView({ block: 'nearest' })
  }, [failure])

  function content() {
    switch (page) {
      case 'settings':
        return (
          <>
            {access.kind === 'paired' && row('mac', <MacIcon />, <><span>{access.name}</span> · {link[access.view.link]}</>)}
            {access.kind === 'demo' && <Row label="Pair your Mac" detail="Leave the demo and connect" icon={<MacIcon />} onClick={access.pair} />}
            {access.kind === 'demo' && row('guide', <Icon><circle cx="10" cy="10" r="8" /><path d="M8 6.5v7l5-3.5Z" /></Icon>, 'What you can try')}
            {appearance && row('appearance', moon, appearanceLabels()[appearance.choice])}
            {row('privacy', shield, access.kind === 'demo' ? 'The demo sends nothing' : `Usage data ${sharing ? 'on' : 'off'}`)}
            {row('help', question, 'Pairing, printing and problems', access.kind === 'demo' ? 'Help and privacy' : titles.help)}
            {row('about', info, 'Version ' + version, 'About Materialize 3D')}
            {access.kind === 'demo' && (
              <button className="mobile-secondary setting-end" onClick={access.reset}><RefreshIcon />Reset sample designs</button>
            )}
          </>
        )
      case 'guide':
        return access.kind === 'demo' && <DemoGuide designs={access.designs} />
      case 'mac':
        return access.kind === 'paired' && (
          <PairedMac mac={access}>
            {pairing}
            <button className="mobile-secondary setting-end" data-to="forget" onClick={() => open('forget')}>{unlink}Forget this Mac</button>
          </PairedMac>
        )
      case 'forget':
        return access.kind === 'paired' && (
          <>
            <div className="setting-symbol">{unlink}</div>
            <h1 tabIndex={-1}>{titles.forget}</h1>
            <p>This removes the pairing and chat list from this {deviceName()} and tries to delete your unsent messages here. Your Mac keeps its chats and files. To block this {deviceName()} too, remove it on your Mac in Settings, Phone and tablet.</p>
            <button className="mobile-primary setting-end" disabled={forgetting} onClick={access.forget}>
              {forgetting ? 'Forgetting…' : 'Forget this Mac'}
            </button>
            <button className="mobile-secondary" disabled={forgetting} onClick={back}>Keep pairing</button>
          </>
        )
      case 'appearance':
        return appearance && <AppearancePage {...appearance} />
      case 'privacy':
        return <Privacy access={access} sharing={sharing} policy={() => open('policy')} />
      case 'policy':
        return (
          <>
            {access.kind === 'paired' && <p>In this app, “Send” means Start for a new design or Send reply for an existing one.</p>}
            <Policy />
            {access.kind !== 'demo' && <PrivacyLink className="mobile-secondary setting-end" label="Open the policy online" />}
          </>
        )
      case 'pairing':
        return <PairingSteps />
      case 'help':
        return (
          <>
            {pairing}
            {row('privacy', shield, 'What leaves this device')}
            {answers(access.kind === 'paired').map(([question, answer]) => <div key={question}><h2>{question}</h2><p>{answer}</p></div>)}
          </>
        )
      case 'about':
        return (
          <>
            <div className="setting-about">
              <img src={mark} width="88" height="88" alt="" />
              <h2>Materialize 3D</h2>
              <p className="setting-detail">Version {version}</p>
            </div>
            <p>Review 3D models from your Mac and ask for changes here.</p>
            {row('privacy', shield)}
            {row('help', question)}
          </>
        )
    }
  }

  return (
    // A swipe on the previous page must not carry its momentum into this one.
    <section key={page} className="mobile-settings" ref={panel} data-page={page}>
      {page === 'settings' ? <h1 tabIndex={-1}>{title}</h1> : (
        <header className="design-bar">
          <button aria-label="Back" disabled={forgetting} onClick={back}><BackIcon /></button>
          {page === 'forget' || page === 'pairing'
            ? <strong>{page === 'forget' ? titles.mac : title}</strong>
            : <h1 tabIndex={-1}>{title}</h1>}
        </header>
      )}
      {content()}
      {failure && <p className="mobile-error" ref={error} role="alert">{failure}</p>}
    </section>
  )
}

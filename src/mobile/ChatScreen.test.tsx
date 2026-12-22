// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ChatEntry, ChatView, MobileChat, ModelChoice } from '../../sidecar/src/protocol'

// The device keeps no draft for this chat yet, and takes each draft write.
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }))
Element.prototype.scrollIntoView = () => {}

import ChatScreen from './ChatScreen'
import { SessionContext, type Session } from './live'
import { Sender } from './outbox'

/** The paired session a chat screen runs in, with the computer reachable and this chat's own outbox. */
const session = (): Session => {
  const sender = new Sender('bracket', 'connected', () => {})
  return { link: 'connected', sends: 0, reconnects: 0, listen: () => () => {}, sender: () => sender }
}

const ASTRA = { provider: 'openai-codex', modelId: 'gpt-6-astra' }
const SOL = { provider: 'openai-codex', modelId: 'gpt-6.1-sol' }

/** One message whose lead handed its helper a task, and the helper's result. */
const handedOff = (at: number, lead: ModelChoice, helper: ModelChoice): ChatEntry[] => [
  { id: at, kind: 'user', text: 'Check the fit', images: [], files: [] },
  { id: at + 1, kind: 'assistant', text: '', calls: [{ id: `call-${at}`, name: 'helper', args: { task: 'Check the fit' } }], model: lead },
  { id: at + 2, kind: 'tool', callId: `call-${at}`, name: 'helper', text: 'It fits.', failed: false, durationMs: 68_000, handoff: { task: 't', conversation: at, helper, startedMs: 0 } },
]

const saved: ChatView = { project: 'bracket', entries: [...handedOff(1, ASTRA, SOL), ...handedOff(10, SOL, ASTRA)], running: false, waiting: null, turn: null, handoffs: [], seq: 1 }
const chat: MobileChat = { id: 'bracket', title: 'Shelf bracket', createdMs: 0, lead: SOL, helper: ASTRA, status: { running: false, printed: false, printFiles: 0, parts: 0, lastMs: 0 } }

vi.stubGlobal('fetch', async (url: string) => {
  const path = url.replace('m3dremote://localhost', '')
  if (path === '/api/v1/chats/bracket') return Response.json(saved)
  if (path === '/api/v1/chats/bracket/files') return Response.json([])
  if (path === '/api/v1/models') return Response.json([{ ...ASTRA, name: 'Astra', description: '' }, { ...SOL, name: 'GPT 6.1 Sol', description: '' }])
  return new Response('Not found', { status: 404 })
})

afterEach(cleanup)
// jsdom has no media queries. These tests run on a tablet, which shows the model beside the chat, unless one says phone.
const screenSize = {
  tablet: true,
  heard: new Set<() => void>(),
  resize(tablet: boolean) {
    this.tablet = tablet
    for (const changed of this.heard) changed()
  },
}
vi.stubGlobal('matchMedia', () => ({
  matches: screenSize.tablet,
  addEventListener: (_: string, changed: () => void) => screenSize.heard.add(changed),
  removeEventListener: (_: string, changed: () => void) => screenSize.heard.delete(changed),
}))
afterEach(() => {
  screenSize.tablet = true
})

describe('ChatScreen', () => {
  it('uses the Mac’s names for unknown versions, including past replies and handoffs outside the picker', async () => {
    const lead = { provider: 'anthropic', modelId: 'next-lead' }
    const helper = { provider: 'openai-codex', modelId: 'previous-helper' }
    const modelNames = [{ ...lead, name: 'Next lead' }, { ...helper, name: 'Previous helper' }]
    const entries: ChatEntry[] = [...handedOff(1, lead, helper), { id: 4, kind: 'assistant', text: 'Done', calls: [], model: lead }]
    const remote = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).endsWith('/models')) return Response.json([{ ...lead, name: 'Next lead', description: '' }])
      if (String(url).endsWith('/files')) return Response.json([])
      return Response.json({ ...saved, modelNames, entries })
    })
    try {
      render(
        <SessionContext.Provider value={session()}>
          <ChatScreen chat={{ ...chat, lead, helper }} writing={false} confirmed={() => true} onPick={() => {}} onBack={() => {}} />
        </SessionContext.Provider>,
      )
      expect((await screen.findByTestId('byline')).textContent).toBe('Next lead')
      expect(screen.getByTestId('model-picker').textContent).toBe('Next lead')
      expect(screen.getByTestId('helper-picker').textContent).toBe('Previous helper')
      for (const row of screen.getAllByTestId('handoff')) expect(row.textContent).toContain('LeadNext leadaskedhelperPrevious helper')
    } finally {
      remote.mockRestore()
    }
  })

  it('names each saved handoff by the pair it ran with, and asks to save a lead picked for the next message', async () => {
    const picks: unknown[] = []
    const { container } = render(
      <SessionContext.Provider value={session()}>
        <ChatScreen chat={chat} writing={false} confirmed={() => true} onPick={(change) => picks.push(change)} onBack={() => {}} />
      </SessionContext.Provider>,
    )
    await screen.findAllByTestId('handoff')
    const pairs = [...container.querySelectorAll('.mobile-chat-pane .handoff-who')].map((line) => line.textContent)
    expect(pairs).toEqual(['LeadAstraaskedhelperGPT 6.1 Sol', 'LeadGPT 6.1 SolaskedhelperAstra'])

    fireEvent.click(await screen.findByTestId('model-picker'))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Lead models' })).getByRole('menuitemradio', { name: 'Astra' }))
    expect(picks).toEqual([{ lead: ASTRA }])
  })

  it('shows no Working line on a chat opened while the computer is away, even when its last news was a running turn', async () => {
    const sender = new Sender('bracket', 'offline', () => {})
    sender.setRunning(true, 5)
    render(
      <SessionContext.Provider value={{ link: 'offline', sends: 0, reconnects: 0, listen: () => () => {}, sender: () => sender }}>
        <ChatScreen chat={chat} writing={false} confirmed={() => true} onPick={() => {}} onBack={() => {}} />
      </SessionContext.Provider>,
    )
    await screen.findByRole('button', { name: 'Send' })
    expect(screen.queryByTestId('working')).toBeNull()
    // Send still waits for the turn the sender last heard of.
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('lets Send go once a read of the chat says the turn ended, even when it has the seq of the running news', async () => {
    // A computer whose clock went back across a restart can number a fresh read like the last news it sent.
    const sender = new Sender('bracket', 'connected', () => {})
    sender.setRunning(true, saved.seq)
    render(
      <SessionContext.Provider value={{ ...session(), sender: () => sender }}>
        <ChatScreen chat={chat} writing={false} confirmed={() => true} onPick={() => {}} onBack={() => {}} />
      </SessionContext.Provider>,
    )
    await screen.findAllByTestId('handoff')
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Make it thicker' } })
    await waitFor(() => expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false))
  })

  it('brings a reply that came on the Model tab into view on the way back, and keeps the place when nothing came', async () => {
    const scrolled: Element[] = []
    const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolled.push(this)
    })
    screenSize.tablet = false
    const heard: ((change: ChatView) => void)[] = []
    const sender = new Sender('bracket', 'connected', () => {})
    const live: Session = { link: 'connected', sends: 0, reconnects: 0, listen: (hear) => (heard.push(hear), () => {}), sender: () => sender }
    render(
      <SessionContext.Provider value={live}>
        <ChatScreen chat={chat} writing={false} confirmed={() => true} onPick={() => {}} onBack={() => {}} />
      </SessionContext.Provider>,
    )
    await screen.findAllByTestId('handoff')
    const end = () => screen.getByTestId('messages').lastElementChild

    // Nothing new comes while the Model tab shows, only a reread of the same chat, as after a reconnect: the way back
    // leaves the transcript where the reader left it.
    fireEvent.click(screen.getByRole('tab', { name: 'Model' }))
    act(() => heard.forEach((hear) => hear({ ...saved, seq: 5 })))
    scrolled.length = 0
    fireEvent.click(screen.getByRole('tab', { name: 'Chat' }))
    expect(scrolled).not.toContain(end())

    // A handoff ends while the Model tab shows, which adds no line: the way back still brings its result into view.
    fireEvent.click(screen.getByRole('tab', { name: 'Model' }))
    const ended = saved.entries.map((entry) => (entry.kind === 'tool' && entry.id === 12 ? { ...entry, text: 'It fits, with 0.2 mm to spare.' } : entry))
    act(() => heard.forEach((hear) => hear({ ...saved, entries: ended, seq: 5.5 })))
    scrolled.length = 0
    fireEvent.click(screen.getByRole('tab', { name: 'Chat' }))
    expect(scrolled).toContain(end())

    // A reply comes while the Model tab shows: the way back brings it into view.
    fireEvent.click(screen.getByRole('tab', { name: 'Model' }))
    const reply = { id: 20, kind: 'assistant' as const, text: 'Here it is.', calls: [], model: SOL }
    act(() => heard.forEach((hear) => hear({ ...saved, entries: [...saved.entries, reply], seq: 6 })))
    scrolled.length = 0
    fireEvent.click(screen.getByRole('tab', { name: 'Chat' }))
    expect(scrolled).toContain(end())

    // A reply comes in the very render that hides the chat: the way back still brings it into view.
    const same = { id: 22, kind: 'assistant' as const, text: 'One more thing.', calls: [], model: SOL }
    act(() => {
      fireEvent.click(screen.getByRole('tab', { name: 'Model' }))
      heard.forEach((hear) => hear({ ...saved, entries: [...saved.entries, reply, same], seq: 6.5 }))
    })
    scrolled.length = 0
    fireEvent.click(screen.getByRole('tab', { name: 'Chat' }))
    expect(scrolled).toContain(end())

    // On the Model tab the screen widens to a split view, so the chat shows, and a reply comes while it shows. The
    // chat follows it itself. Narrowed and back on Chat, the reader missed nothing and keeps their place.
    fireEvent.click(screen.getByRole('tab', { name: 'Model' }))
    act(() => screenSize.resize(true))
    const later = { id: 21, kind: 'assistant' as const, text: 'And the lid.', calls: [], model: SOL }
    act(() => heard.forEach((hear) => hear({ ...saved, entries: [...saved.entries, reply, same, later], seq: 7 })))
    act(() => screenSize.resize(false))
    scrolled.length = 0
    fireEvent.click(screen.getByRole('tab', { name: 'Chat' }))
    expect(scrolled).not.toContain(end())
    spy.mockRestore()
  })

  it('gives the role menus the room measured above the composer, so a short screen scrolls the menu instead of losing it', async () => {
    const measured = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.tagName === 'FORM' ? DOMRect.fromRect({ x: 0, y: 150, width: 300, height: 120 }) : DOMRect.fromRect()
    })
    const { container } = render(
      <SessionContext.Provider value={session()}>
        <ChatScreen chat={chat} writing={false} confirmed={() => true} onPick={() => {}} onBack={() => {}} />
      </SessionContext.Provider>,
    )
    await screen.findByTestId('helper-picker')
    const shown = container.querySelector<HTMLElement>('.mobile-chat')
    await waitFor(() => expect(shown?.style.getPropertyValue('--menu-room')).toBe('146px'))
    measured.mockRestore()
  })

  it('holds Send while a write to the computer is out, and lets it go after', async () => {
    const shared = session()
    const screenWith = (writing: boolean) => (
      <SessionContext.Provider value={shared}>
        <ChatScreen chat={chat} writing={writing} confirmed={() => !writing} onPick={() => {}} onBack={() => {}} />
      </SessionContext.Provider>
    )
    const { rerender } = render(screenWith(true))
    fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'Make it thicker' } })
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true)

    rerender(screenWith(false))
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false)
  })
})

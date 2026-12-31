// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ChatEntry, ChatView, MobileChat, ModelChoice } from '../../sidecar/src/protocol'

// The device keeps no draft for this chat yet, and takes each draft write.
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }))
Element.prototype.scrollIntoView = () => {}
// jsdom has no WebGL. This renderer lets the viewer get as far as asking for its file.
vi.mock('three', async (importOriginal) => ({
  ...await importOriginal<typeof import('three')>(),
  WebGLRenderer: class { domElement = document.createElement('canvas'); setPixelRatio() {} setSize() {} render() {} forceContextLoss() {} dispose() {} },
}))

import { openRoles, shownPair } from './roleTest'
HTMLDialogElement.prototype.showModal = function () { this.open = true }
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

const saved: ChatView = { project: 'bracket', entries: [...handedOff(1, ASTRA, SOL), ...handedOff(10, SOL, ASTRA)], running: false, waiting: null, turn: null, work: null, handoffs: [], seq: 1 }
const chat: MobileChat = { id: 'bracket', title: 'Shelf bracket', createdMs: 0, lead: SOL, helper: ASTRA, status: { running: false, printed: false, printFiles: 0, parts: 0, lastMs: 0 } }

vi.stubGlobal('fetch', async (url: string) => {
  const path = url.replace('m3dremote://localhost', '')
  if (path === '/api/v1/chats/bracket') return Response.json(saved)
  if (path === '/api/v1/chats/bracket/files') return Response.json([{ rel: 'bracket.stl', size: 12000000, modifiedMs: 1 }])
  if (path === '/api/v1/models') return Response.json([{ ...ASTRA, name: 'Astra', description: '' }, { ...SOL, name: 'GPT 6.1 Sol', description: '' }])
  return new Response('Not found', { status: 404 })
})

afterEach(cleanup)

describe('ChatScreen', () => {
  it('uses the Mac’s names for unknown versions only in the pickers', async () => {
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
      await screen.findByText('Materialize 3D')
      expect(screen.queryByText('Next lead')).toBeNull()
      expect(shownPair()).toEqual({ lead: 'Next lead', helper: 'Previous helper' })
      expect(screen.getByTestId('messages').textContent).not.toMatch(/Next lead|Previous helper/)
    } finally {
      remote.mockRestore()
    }
  }, 10_000)

  it('keeps the two handoffs in separate turns and asks to save a lead picked for the next message', async () => {
    const picks: unknown[] = []
    render(
      <SessionContext.Provider value={session()}>
        <ChatScreen chat={chat} writing={false} confirmed={() => true} onPick={(change) => picks.push(change)} onBack={() => {}} />
      </SessionContext.Provider>,
    )
    expect(await screen.findAllByRole('button', { name: 'See the steps' })).toHaveLength(2)
    expect(screen.getAllByText('Materialize 3D')).toHaveLength(2)

    expect(screen.queryByText('Astra')).toBeNull()
    const menu = screen.getByRole('button', { name: 'Design menu' })
    fireEvent.click(menu)
    const sheet = within(screen.getByRole('dialog', { name: chat.title }))
    expect(await sheet.findByText('View files')).toBeTruthy()
    expect(sheet.getByText('1 model')).toBeTruthy()
    expect(sheet.getByText('Share the model')).toBeTruthy()
    expect(sheet.queryByText(/Mark as printed|GPT 6.1 Sol/)).toBeNull()
    fireEvent.click(sheet.getByText('Who does the work'))
    expect(screen.getByText('Makes the model and answers you')).toBeTruthy()
    expect(screen.getByText('Helps with smaller jobs')).toBeTruthy()
    expect(screen.queryByText(/normal choice/i)).toBeNull()
    const choose = () => {
      fireEvent.click(screen.getByLabelText('Lead: GPT 6.1 Sol'))
      const choices = within(screen.getByRole('dialog', { name: 'Choose an AI' }))
      expect(choices.getByRole('radio', { name: 'GPT 6.1 Sol', checked: true })).toBeTruthy()
      expect(choices.getAllByText('By OpenAI')).toHaveLength(2)
      expect(choices.getByText('Each can make a model and answer you.')).toBeTruthy()
      fireEvent.click(choices.getByRole('radio', { name: 'Astra' }))
      fireEvent.click(choices.getByText('Done'))
    }
    choose()
    fireEvent.click(screen.getByLabelText(/^Helper: /, { selector: 'button' }))
    expect(screen.getByText('Each can help with smaller jobs.')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Back'))
    fireEvent.click(screen.getByLabelText('Close'))
    expect(document.activeElement).toBe(menu)
    expect(picks).toEqual([])
    openRoles()
    choose()
    fireEvent.click(screen.getByRole('switch', { checked: true }))
    expect(picks).toEqual([])
    fireEvent.click(screen.getByText('Save'))
    expect(picks).toEqual([{ lead: ASTRA }, { helper: null }])
    expect(screen.queryByRole('dialog')).toBeNull()
  }, 10_000)

  it('says there is no model under the title only when the file list holds none', async () => {
    let list: (files: unknown[]) => void = () => {}
    const remote = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).endsWith('/files')) return new Promise((resolve) => (list = (files) => resolve(Response.json(files))))
      if (String(url).endsWith('/models')) return Response.json([])
      return Response.json(saved)
    })
    const under = () => document.querySelector('.mobile-standing .design-standing')?.textContent ?? ''
    const show = async (files?: unknown[], status = chat.status) => {
      cleanup()
      render(
        <SessionContext.Provider value={session()}>
          <ChatScreen chat={{ ...chat, status }} writing={false} confirmed={() => true} onPick={() => {}} onBack={() => {}} />
        </SessionContext.Provider>,
      )
      await screen.findAllByRole('button', { name: 'See the steps' })
      if (files) await act(async () => list(files))
    }
    try {
      await show()
      expect(under()).toBe('')
      // Whether a print file is there is not known before the list is.
      await show(undefined, { ...chat.status, parts: 1 })
      expect(under()).toBe('Model made')
      await show([])
      expect(under()).toBe('No model yet')
      // The summary does not count a file the person attached.
      await show([{ rel: 'refs/theirs.stl', size: 100 * 1024 * 1024, modifiedMs: 1 }])
      expect(under()).toBe('Model made')
      // A 3MF the person attached is no print file. One the agent made is, before the summary counts it.
      await show([{ rel: 'refs/theirs.3mf', size: 100 * 1024 * 1024, modifiedMs: 1 }], { ...chat.status, parts: 1 })
      expect(under()).toBe('Model made · no print file yet')
      await show([{ rel: 'bracket.3mf', size: 100 * 1024 * 1024, modifiedMs: 1 }], { ...chat.status, parts: 1 })
      expect(under()).toBe('Model made')
      await show([{ rel: 'bracket.stl', size: 100 * 1024 * 1024, modifiedMs: 1 }], { ...chat.status, parts: 1 })
      expect(under()).toBe('Model made · no print file yet')
    } finally {
      remote.mockRestore()
    }
  })

  it.each([
    { made: ['bracket.stl'], count: '2 models', groups: { Models: ['bracket.stl', 'theirs.3mf'] } },
    { made: ['bracket.3mf', 'bracket.stl'], count: '2 models and 1 print file', groups: { 'Print file': ['bracket.3mf'], Models: ['bracket.stl', 'theirs.3mf'] } },
  ])('lists the person’s own 3MF with the models, as the Mac does: $count', async ({ made, count, groups }) => {
    const files = [...made, 'refs/draft-5/theirs.3mf'].map((rel) => ({ rel, size: 100 * 1024 * 1024, modifiedMs: 1 }))
    const remote = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).endsWith('/files')) return Response.json(files)
      if (String(url).endsWith('/models')) return Response.json([])
      return Response.json(saved)
    })
    try {
      render(
        <SessionContext.Provider value={session()}>
          <ChatScreen chat={{ ...chat, status: { ...chat.status, parts: made.length } }} writing={false} confirmed={() => true} onPick={() => {}} onBack={() => {}} />
        </SessionContext.Provider>,
      )
      fireEvent.click(await screen.findByRole('button', { name: 'Design menu' }))
      const menu = within(screen.getByRole('dialog', { name: chat.title }))
      const browse = await menu.findByRole('button', { name: 'View files' })
      const said = document.getElementById('menu-files')?.textContent
      fireEvent.click(browse)
      const sheet = screen.getByRole('dialog', { name: 'Files' })
      // Each file sits under the heading above it.
      const listed: Record<string, string[]> = {}
      let heading = ''
      for (const node of sheet.querySelectorAll('h4, .ai-row strong')) {
        if (node.tagName === 'H4') listed[(heading = node.textContent ?? '')] = []
        else listed[heading].push(node.textContent ?? '')
      }
      expect({ said, listed, toPrint: within(sheet).queryByText('Open the print file on your Mac to print.') !== null })
        .toEqual({ said: count, listed: groups, toPrint: 'Print file' in groups })
    } finally {
      remote.mockRestore()
    }
  })

  it('shows no Working line on a chat opened while the computer is away, even when its last news was a running turn', async () => {
    const sender = new Sender('bracket', 'offline', () => {})
    sender.setRunning(true, 5)
    render(
      <SessionContext.Provider value={{ link: 'offline', sends: 0, reconnects: 0, listen: () => () => {}, sender: () => sender }}>
        <ChatScreen chat={{ ...chat, status: { ...chat.status, running: true } }} writing={false} confirmed={() => true} onPick={() => {}} onBack={() => {}} />
      </SessionContext.Provider>,
    )
    await screen.findByRole('button', { name: 'Send reply' })
    expect(screen.getByText('Was working when last seen')).toBeTruthy()
    expect(screen.queryByText(/^Working|The work goes on/)).toBeNull()
    // Send still waits for the turn the sender last heard of.
    expect((screen.getByRole('button', { name: 'Send reply' }) as HTMLButtonElement).disabled).toBe(true)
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
    await screen.findAllByRole('button', { name: 'See the steps' })
    fireEvent.change(screen.getByRole('textbox', { name: 'Ask for a change' }), { target: { value: 'Make it thicker' } })
    await waitFor(() => expect((screen.getByRole('button', { name: 'Send reply' }) as HTMLButtonElement).disabled).toBe(false))
  })

  it('brings a reply that came behind the model into view on the way back, and keeps the place when nothing came', async () => {
    const scrolled: Element[] = []
    const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolled.push(this)
    })
    const heard: ((change: ChatView) => void)[] = []
    const sender = new Sender('bracket', 'connected', () => {})
    const live: Session = { link: 'connected', sends: 0, reconnects: 0, listen: (hear) => (heard.push(hear), () => {}), sender: () => sender }
    render(
      <SessionContext.Provider value={live}>
        <ChatScreen chat={chat} writing={false} confirmed={() => true} onPick={() => {}} onBack={() => {}} />
      </SessionContext.Provider>,
    )
    await screen.findAllByRole('button', { name: 'See the steps' })
    // The print offer comes with the file list read after the last turn, and it is a new line of its own.
    await screen.findByRole('button', { name: 'Make the print file' })
    const end = () => screen.getByTestId('messages').lastElementChild

    // Nothing new comes while the model fills the screen, only a reread of the same chat, as after a reconnect: the way back
    // leaves the transcript where the reader left it.
    fireEvent.click(screen.getByRole('button', { name: 'View model' }))
    act(() => heard.forEach((hear) => hear({ ...saved, seq: 5 })))
    scrolled.length = 0
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(scrolled).not.toContain(end())

    // A handoff ends while the model fills the screen, which adds no line: the way back still brings its result into view.
    fireEvent.click(screen.getByRole('button', { name: 'View model' }))
    const ended = saved.entries.map((entry) => (entry.kind === 'tool' && entry.id === 12 ? { ...entry, text: 'It fits, with 0.2 mm to spare.' } : entry))
    act(() => heard.forEach((hear) => hear({ ...saved, entries: ended, seq: 5.5 })))
    scrolled.length = 0
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(scrolled).toContain(end())

    // A reply comes while the model fills the screen: the way back brings it into view.
    fireEvent.click(screen.getByRole('button', { name: 'View model' }))
    const reply = { id: 20, kind: 'assistant' as const, text: 'Here it is.', calls: [], model: SOL }
    act(() => heard.forEach((hear) => hear({ ...saved, entries: [...saved.entries, reply], seq: 6 })))
    scrolled.length = 0
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(scrolled).toContain(end())

    // A reply comes in the very render that hides the chat: the way back still brings it into view.
    const same = { id: 22, kind: 'assistant' as const, text: 'One more thing.', calls: [], model: SOL }
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'View model' }))
      heard.forEach((hear) => hear({ ...saved, entries: [...saved.entries, reply, same], seq: 6.5 }))
    })
    scrolled.length = 0
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(scrolled).toContain(end())

    // A reply already seen in the chat does not move the reader after another look at the model.
    const later = { id: 21, kind: 'assistant' as const, text: 'And the lid.', calls: [], model: SOL }
    act(() => heard.forEach((hear) => hear({ ...saved, entries: [...saved.entries, reply, same, later], seq: 7 })))
    fireEvent.click(screen.getByRole('button', { name: 'View model' }))
    scrolled.length = 0
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(scrolled).not.toContain(end())
    spy.mockRestore()
  }, 20_000)

  it('still lets the helper be turned off if the list of choices fails', async () => {
    const picks: unknown[] = []
    const remote = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).endsWith('/models')) return new Response('Unavailable', { status: 500 })
      if (String(url).endsWith('/files')) return Response.json([])
      return Response.json(saved)
    })
    try {
      render(
        <SessionContext.Provider value={session()}>
          <ChatScreen chat={chat} writing={false} confirmed={() => true} onPick={(change) => picks.push(change)} onBack={() => {}} />
        </SessionContext.Provider>,
      )
      await screen.findAllByText('Materialize 3D')
      openRoles()
      await screen.findByText(/Unavailable/)
      expect(screen.getByLabelText(/^Lead:/).hasAttribute('disabled')).toBe(true)
      fireEvent.click(screen.getByRole('switch', { checked: true }))
      fireEvent.click(screen.getByText('Save'))
      expect(picks).toEqual([{ helper: null }])
    } finally {
      remote.mockRestore()
    }
  })

  it('holds Send while a write to the computer is out, and lets it go after', async () => {
    const shared = session()
    const screenWith = (writing: boolean) => (
      <SessionContext.Provider value={shared}>
        <ChatScreen chat={chat} writing={writing} confirmed={() => !writing} onPick={() => {}} onBack={() => {}} />
      </SessionContext.Provider>
    )
    const { rerender } = render(screenWith(true))
    fireEvent.change(await screen.findByRole('textbox', { name: 'Ask for a change' }), { target: { value: 'Make it thicker' } })
    expect(screen.getByRole('button', { name: 'Send reply' }).hasAttribute('disabled')).toBe(true)

    rerender(screenWith(false))
    expect(screen.getByRole('button', { name: 'Send reply' }).hasAttribute('disabled')).toBe(false)
  })
})

describe('a file replaced on the computer after its list was read', () => {
  const small = { rel: 'bracket.stl', size: 1000, modifiedMs: 1 }
  /** The computer lists `small`, and refuses its download as the phone does when the answer is another size. */
  const replaced = (listedAfter: typeof small) => {
    const seen = { lists: 0, asked: [] as string[], refused: 0 }
    const remote = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const path = String(url).replace('m3dremote://localhost/api/v1/chats/bracket', '')
      // The file is replaced between the list and the download, so only a list read after the refusal shows it.
      if (path === '/files') {
        seen.lists += 1
        return Response.json([seen.refused === 0 ? small : listedAfter])
      }
      if (path.startsWith('/files/')) {
        seen.asked.push(path)
        // Answered once the reads that opening the screen starts are done.
        await new Promise((resolve) => setTimeout(resolve, 20))
        seen.refused += 1
        return new Response('This file changed on your computer.', { status: 412 })
      }
      return path === '' ? Response.json(saved) : Response.json([])
    })
    render(
      <SessionContext.Provider value={session()}>
        <ChatScreen chat={chat} writing={false} confirmed={() => true} onPick={() => {}} onBack={() => {}} />
      </SessionContext.Provider>,
    )
    return { seen, remote }
  }

  it('reads the list again, and a file that is large now waits for Load the model', async () => {
    const { seen, remote } = replaced({ rel: 'bracket.stl', size: 20_000_000, modifiedMs: 2 })
    try {
      expect(await screen.findByRole('button', { name: 'Load the model' })).toBeTruthy()
      expect(screen.getByText('bracket.stl · 19.1 MB')).toBeTruthy()
      expect(seen.asked).toEqual(['/files/bracket.stl?v=1&size=1000'])
    } finally {
      remote.mockRestore()
    }
  })

  it('does not ask over and over while the list stays the same, and Try again asks once more', async () => {
    const { seen, remote } = replaced(small)
    try {
      await screen.findByText('Could not show this model. This file changed on your computer.')
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
      expect(seen.asked).toHaveLength(1)
      const before = seen.lists
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
      expect(seen.asked).toHaveLength(2)
      expect(seen.lists).toBe(before + 1)
    } finally {
      remote.mockRestore()
    }
  })
})

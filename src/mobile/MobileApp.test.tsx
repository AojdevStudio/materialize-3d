// @vitest-environment jsdom
import fc from 'fast-check'
import { version } from '../../package.json'
import type { ChatEntry, MobileChatView } from '../../sidecar/src/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const { qrText, scanner, viewer } = vi.hoisted(() => ({
  /** The URL the model viewer loaded, each time it loaded one. */
  viewer: { loads: [] as string[] },
  qrText: { value: null as string | Error | Promise<string> | null },
  scanner: { checkPermissions: vi.fn(), requestPermissions: vi.fn(), scan: vi.fn(), cancel: vi.fn(), openAppSettings: vi.fn() },
}))
vi.mock('@tauri-apps/api/core', async () => (await import('./computerMock')).tauriCore())
// jsdom has no WebGL. The viewer loads its model each time its URL changes, so this one records those URLs.
vi.mock('../studio/ModelView', async () => {
  const { useEffect } = await import('react')
  return {
    default: function ModelView({ url }: { url: string }) {
      useEffect(() => void viewer.loads.push(url), [url])
      return <div data-testid="model-view" />
    },
  }
})
vi.mock('@tauri-apps/plugin-barcode-scanner', () => ({ Format: { QRCode: 'QR_CODE' }, ...scanner }))
// jsdom draws no pictures, so the picture's QR text is set by each test.
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: async () => Promise.reject(new Error('No app opens this link.')) }))
vi.mock('./qr', () => ({
  readQrPicture: async () => {
    if (qrText.value instanceof Error) throw qrText.value
    return qrText.value
  },
}))
Element.prototype.scrollIntoView = () => {}
// jsdom has no modal dialogs. `layout.spec.ts` checks Escape, the focus and what is behind the sheet in a real browser.
HTMLDialogElement.prototype.showModal = function () {
  this.open = true
}

import { answerWithDrafts, ASTRA, computer, computerWithRoles, device, invoke, kept, linkIs, SOL, stream } from './computerMock'
import { pickRole, shownPair } from './roleTest'
import MobileApp from './MobileApp'
import Pairing from './Pairing'
import { PREVIEW_LIMIT, type DeviceDraft } from './remote'
import remoteRs from '../../src-mobile/src/remote.rs?raw'

const link = 'https://studio.tail1234.ts.net:47380/pair?code=K7Q2'

function answer(commands: Record<string, unknown>) {
  invoke.mockImplementation(async (command: string) => command === 'pairing_attempt' ? 7 : commands[command])
}

/** A chat, in the shape the phone service lists it. */
const listedChat = (id: string, title: string) => ({
  id,
  title,
  createdMs: 0,
  lead: { provider: 'anthropic', modelId: 'claude-opus-5-5' },
  helper: null,
  status: { running: false, printed: false, printFiles: 0, parts: 0, lastMs: 0 },
})
const chats = () => Response.json([listedChat('desk-clip', 'Desk cable clip')])
const deskClip = {
  project: 'desk-clip',
  entries: [{ id: 1, kind: 'user', text: 'Make a clip that holds a cable on the edge of my desk.', images: [], files: [] }],
  running: false,
  waiting: null,
  turn: null,
  handoffs: [],
  seq: 1,
}
/** The computer's answers by path. A path it does not list answers 404. */
const computerAnswers = (answer: () => Response, routes: Record<string, () => Response | Promise<Response>> = {}) =>
  vi.stubGlobal('fetch', async (url: string) => {
    const path = url.replace('m3dremote://localhost', '')
    if (path === '/api/v1/chats') return answer()
    return routes[path]?.() ?? new Response('Not found', { status: 404 })
  })
computerAnswers(chats)

afterEach(async () => {
  localStorage.clear()
  vi.useRealTimers()
  computerAnswers(chats)
  Object.values(scanner).forEach((mock) => mock.mockReset())
  cleanup()
  // A chat screen writes its draft as it closes, a tick later, so that write lands before the next test.
  await new Promise((resolve) => setTimeout(resolve, 0))
  invoke.mockReset()
  qrText.value = null
  // The next test's screen makes its own link watcher, so a message never reaches this one's.
  stream.heard = null
})

const choosePicture = () =>
  fireEvent.change(screen.getByTestId('picture-input'), { target: { files: [new File(['png'], 'code.png', { type: 'image/png' })] } })

const button = (name: string) => screen.getByRole('button', { name })
const startPairing = async () => fireEvent.click(await screen.findByRole('button', { name: 'Pair your Mac' }))

describe('starting a design', () => {
  beforeEach(() => {
    kept.clear()
    answerWithDrafts({ paired_computer: computer, phone_requests: ['new/draft', 'new/send'] })
  })

  const created = { id: deskClip.project, title: 'Desk cable clip', createdMs: 10, model: SOL, helper: null }

  async function start() {
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    fireEvent.click(await screen.findByRole('button', { name: 'New design' }))
    return screen.findByRole('textbox', { name: 'What do you need?' })
  }

  it('offers no new design while Forget is pending', async () => {
    computerAnswers(() => Response.json([]))
    const release = holdForget()
    try {
      await act(async () => { render(<MobileApp />) })
      await linkIs({ kind: 'connected' })
      const plus = screen.getByLabelText('New design', { selector: 'button' })
      await forget()
      expect(screen.getByText('Forgetting…')).toBeTruthy()
      expect(plus.isConnected).toBe(false)
      const designs = screen.getByText('Designs', { selector: 'button' })
      fireEvent.click(designs)
      expect(designs.getAttribute('aria-current')).toBe('page')
      expect(screen.queryByRole('button', { name: 'New design' })).toBeNull()
    } finally {
      await act(async () => { release() })
      device.forgetWaits = null
    }
    expect(screen.getByText('Pair your Mac')).toBeTruthy()
  })

  it('retries a failed list refresh inside the start sheet after a refusal', async () => {
    let fail = false
    computerAnswers(() => fail ? new Response('List unavailable', { status: 500 }) : chats(), {
      '/api/v1/new/draft': () => Response.json({ rev: 17 }),
      '/api/v1/new/send': () => {
        fail = true
        return Response.json({ error: 'Draft changed' }, { status: 409 })
      },
    })
    const field = await start()
    fireEvent.change(field, { target: { value: 'A clip' } })
    fireEvent.click(button('Make it'))
    const sheet = within(screen.getByRole('dialog', { name: 'What do you need?' }))
    await sheet.findByText('Draft changed')
    fireEvent.change(sheet.getByRole('textbox'), { target: { value: 'A clip for the desk' } })
    expect(button('Make it').hasAttribute('disabled')).toBe(true)
    fail = false
    fireEvent.click(await sheet.findByRole('button', { name: 'Load again' }))
    await waitFor(() => expect(button('Make it').hasAttribute('disabled')).toBe(false))
    expect(sheet.getByDisplayValue('A clip for the desk')).toBeTruthy()
  })

  it('lets an older Mac show designs and accept replies while a file list is pending', async () => {
    const old = (id: string) => ({ ...listedChat(id, id), status: { running: false, printed: false, printFiles: 0, lastMs: 0 } })
    let finish!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => (finish = resolve))
    const files = vi.fn(() => pending)
    const listed = [old('slow'), old('desk-clip')]
    computerAnswers(() => Response.json(listed), {
      '/api/v1/chats/slow/files': files,
      '/api/v1/chats/desk-clip/files': () => Response.json([{ rel: 'clip.stl', size: 123, modifiedMs: 0 }]),
      '/api/v1/chats/desk-clip': () => Response.json(deskClip),
      '/api/v1/models': () => Response.json([]),
    })
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    await waitFor(() => expect(button('desk-clip').textContent).toContain('Model made'))
    expect(files).toHaveBeenCalledTimes(1)
    expect(button('slow').textContent).not.toContain('No model yet')
    fireEvent.click(button('desk-clip'))
    fireEvent.change(await screen.findByLabelText('Ask for a change'), { target: { value: 'Longer' } })
    await waitFor(() => expect(sendButton().disabled).toBe(false))
    await act(async () => finish(Response.json([])))
  })

  it('ignores an old file lookup once a newer list supplies the part count', async () => {
    let finish!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => (finish = resolve))
    const files = vi.fn(() => pending)
    let current = false
    const old = { ...listedChat('clip', 'Clip'), status: { running: false, printed: false, printFiles: 0, lastMs: 0 } }
    computerAnswers(() => Response.json([current ? listedChat('clip', 'Clip') : old]), { '/api/v1/chats/clip/files': files })
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    await waitFor(() => expect(files).toHaveBeenCalled())
    current = true
    fireEvent.click(await screen.findByRole('button', { name: /Refresh, Synced/ }))
    await waitFor(() => expect(button('Clip').textContent).toContain('No model yet'))
    await act(async () => finish(Response.json([{ rel: 'clip.stl', size: 123, modifiedMs: 0 }])))
    expect(button('Clip').textContent).toContain('No model yet')
  })

  it('offers no creation without a pairing', async () => {
    answer({ paired_computer: null })
    render(<MobileApp />)
    await screen.findByRole('button', { name: 'Pair your Mac' })
    expect(screen.queryByRole('button', { name: 'New design' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Make it' })).toBeNull()
  })

  it('keeps the draft visible offline without offering to send', async () => {
    const field = await start()
    fireEvent.change(field, { target: { value: 'A clip' } })
    fireEvent.click(button('Close'))
    await linkIs({ kind: 'offline', detail: 'Disconnected' })
    fireEvent.click(button('New design'))
    expect(await screen.findByDisplayValue('A clip')).toBeTruthy()
    expect(button('Make it').hasAttribute('disabled')).toBe(true)
  })

  it.each([400, 401, 409, 413, 422, 423])('shows a %i refusal once and returns the words for editing', async (status) => {
    let sends = 0
    computerAnswers(chats, {
      '/api/v1/new/draft': () => Response.json({ rev: 17 }),
      '/api/v1/new/send': () => {
        sends++
        return Response.json({ error: 'Request refused' }, { status })
      },
    })
    fireEvent.change(await start(), { target: { value: 'A clip' } })
    fireEvent.click(button('Make it'))
    expect((await screen.findByRole('alert')).textContent).toBe('Request refused')
    expect(sends).toBe(1)
    expect(screen.getByDisplayValue('A clip').hasAttribute('disabled')).toBe(false)
  })

  it('a revoked pairing cannot save or send a first message', async () => {
    const writes: string[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (!init?.method) return chats()
      writes.push(url.replace('m3dremote://localhost/api/v1', ''))
      return Response.json({ error: 'This device is not paired with this computer.' }, { status: 401 })
    })
    fireEvent.change(await start(), { target: { value: 'A clip' } })
    fireEvent.click(button('Make it'))
    expect((await screen.findByRole('alert')).textContent).toContain('not paired')
    expect(screen.getByDisplayValue('A clip')).toBeTruthy()
    expect(writes).toEqual(['/new/draft'])
  })

  it('lets the person replace a stale revision after recovery', async () => {
    kept.set('new', { text: 'A clip', pictures: [], sent: { rev: 12 } })
    const sends: number[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.endsWith('/new/draft')) return Response.json({ rev: 13 })
      if (url.endsWith('/new/send')) {
        sends.push(JSON.parse(String(init?.body)).rev)
        if (sends.length === 1) return Response.json({ error: 'Draft changed' }, { status: 409 })
        return Response.json({ project: created })
      }
      if (url.endsWith('/chats/desk-clip')) return Response.json(deskClip)
      return Response.json([])
    })
    await start()
    expect((await screen.findByRole('alert')).textContent).toBe('Draft changed')
    expect(sends).toEqual([12])
    fireEvent.click(button('Make it'))
    await screen.findByRole('button', { name: 'Design menu' })
    expect(sends).toEqual([12, 13])
  })

  it('keeps the same revision on retry after a refused start, even across relaunch', async () => {
    let saves = 0
    const sends: number[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.endsWith('/new/draft')) return Response.json({ rev: ++saves })
      if (url.endsWith('/new/send')) {
        sends.push(JSON.parse(String(init?.body)).rev)
        if (sends.length === 1) return Response.json({ error: 'Engine unavailable' }, { status: 422 })
        return Response.json({ project: created })
      }
      if (url.endsWith('/chats/desk-clip')) return Response.json(deskClip)
      return Response.json([])
    })
    fireEvent.change(await start(), { target: { value: deskClip.entries[0].text } })
    fireEvent.click(button('Make it'))
    await screen.findByRole('alert')
    fireEvent.click(button('Close'))
    cleanup()
    stream.heard = null
    await start()
    expect(sends).toEqual([1])
    fireEvent.click(button('Make it'))
    await screen.findByRole('button', { name: 'Design menu' })
    expect(sends).toEqual([1, 1])
    expect(saves).toBe(1)
  })

  it('opens the project in the send answer even when the list omits it', async () => {
    computerAnswers(() => Response.json([]), {
      '/api/v1/new/draft': () => Response.json({ rev: 17 }),
      '/api/v1/new/send': () => Response.json({ project: created }),
      '/api/v1/chats/desk-clip': () => Response.json(deskClip),
      '/api/v1/chats/desk-clip/files': () => Response.json([]),
    })
    fireEvent.change(await start(), { target: { value: deskClip.entries[0].text } })
    fireEvent.click(button('Make it'))
    await screen.findByRole('button', { name: 'Design menu' })
    expect(await screen.findByText(deskClip.entries[0].text)).toBeTruthy()
  })

  it('keeps the words and photo when closed without creating a design', async () => {
    computerAnswers(() => Response.json([]))
    const field = await start()
    fireEvent.change(field, { target: { value: 'A cable clip' } })
    fireEvent.change(screen.getByLabelText('Choose photo'), { target: { files: [new File(['png'], 'clip.png')] } })
    await screen.findByRole('img', { name: 'clip.png' })
    fireEvent.click(button('Close'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText('What do you need? Describe it and your Mac builds it.')).toBeTruthy()
    fireEvent.click(button('New design'))
    expect(await screen.findByDisplayValue('A cable clip')).toBeTruthy()
    expect(screen.getByRole('img', { name: 'clip.png' })).toBeTruthy()
    expect(button('Make it')).toBeTruthy()
  })

  it('sends the words and photo only on Make it and opens the resulting design', async () => {
    const writes: unknown[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const path = url.replace('m3dremote://localhost/api/v1', '')
      if (init?.body) writes.push([init.method, path, JSON.parse(String(init.body))])
      if (path === '/new/draft') return Response.json({ rev: 17 })
      if (path === '/new/send') return Response.json({ project: created })
      if (path === '/chats') return writes.length === 2 ? chats() : Response.json([])
      if (path === '/chats/desk-clip') return Response.json(deskClip)
      return Response.json([])
    })
    const field = await start()
    fireEvent.change(field, { target: { value: deskClip.entries[0].text } })
    fireEvent.change(screen.getByLabelText('Choose photo'), { target: { files: [new File(['png'], 'clip.png')] } })
    await screen.findByRole('img', { name: 'clip.png' })
    expect(writes).toEqual([])
    fireEvent.click(button('Make it'))
    await screen.findByRole('button', { name: 'Design menu' })
    expect(await screen.findByText(deskClip.entries[0].text)).toBeTruthy()
    expect(writes).toEqual([
      ['PUT', '/new/draft', { text: deskClip.entries[0].text, pictures: [{ name: 'clip.png', data: 'cG5n' }] }],
      ['POST', '/new/send', { rev: 17 }],
    ])
  })

  it('reads v0.4.0 files when parts are absent and explains why it cannot start', async () => {
    answerWithDrafts({ paired_computer: computer, phone_requests: [] })
    const old = (id: string) => ({ ...listedChat(id, id), status: { running: false, printed: false, printFiles: 0, lastMs: 0 } })
    computerAnswers(() => Response.json([old('Clip'), old('Empty')]), {
      '/api/v1/chats/Clip/files': () => Response.json([{ rel: 'clip.stl', size: 123, modifiedMs: 0 }]),
      '/api/v1/chats/Empty/files': () => Response.json([{ rel: 'refs/clip.stl', size: 123, modifiedMs: 0 }]),
    })
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    expect((await screen.findByRole('button', { name: 'Clip' })).textContent).toContain('Model made')
    expect(button('Empty').textContent).toContain('No model yet')
    expect(document.body.textContent).not.toContain('undefined parts')
    fireEvent.click(button('Library'))
    expect(button('Clip')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Empty' })).toBeNull()
    fireEvent.click(button('Designs'))
    fireEvent.click(button('New design'))
    expect(await screen.findByText('Update Materialize 3D on your Mac to start designs here.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Make it' })).toBeNull()
  })

  it.each([true, false])('waits for an older Mac before calling Library empty (printed %s)', async (printed) => {
    const old = { ...listedChat('clip', 'Cable clip'), status: { running: false, printed, printFiles: 0, lastMs: 1 } }
    let finish!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => (finish = resolve))
    const files = vi.fn(() => pending)
    computerAnswers(() => Response.json([old]), { '/api/v1/chats/clip/files': files })
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    await waitFor(() => expect(files).toHaveBeenCalled())
    fireEvent.click(button('Library'))
    const library = within(screen.getByRole('region', { name: 'Library' }))
    expect(library.queryByText('No models yet')).toBeNull()
    expect(library.getByText('Loading the model files')).toBeTruthy()
    fireEvent.click(library.getByRole('radio', { name: 'Print files' }))
    expect(library.getByText('No print files yet')).toBeTruthy()
    fireEvent.click(library.getByRole('radio', { name: 'Printed' }))
    expect(library.getByText(printed ? 'Loading the model files' : 'Nothing marked printed')).toBeTruthy()
    await act(async () => finish(Response.json([{ rel: 'clip.stl', size: 123, modifiedMs: 1 }])))
    fireEvent.click(library.getByRole('radio', { name: 'All models' }))
    expect(await library.findByRole('button', { name: 'Cable clip' })).toBeTruthy()
    expect(library.queryByText('Loading the model files')).toBeNull()
  })

  it('offers a retry when an older Mac cannot confirm an empty Library', async () => {
    const old = { ...listedChat('clip', 'Cable clip'), status: { running: false, printed: false, printFiles: 0, lastMs: 1 } }
    let unavailable = true
    computerAnswers(() => Response.json([old]), {
      '/api/v1/chats/clip/files': () => unavailable ? new Response('', { status: 502 }) : Response.json([]),
    })
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    fireEvent.click(button('Library'))
    const library = within(screen.getByRole('region', { name: 'Library' }))
    expect(await library.findByText('The model files did not load.')).toBeTruthy()
    expect(library.queryByText('No models yet')).toBeNull()
    unavailable = false
    fireEvent.click(library.getByRole('button', { name: 'Reload files' }))
    expect(await library.findByText('No models yet')).toBeTruthy()
  })

  it('keeps a known model in Library when the same older design cannot refresh its files', async () => {
    const older = { ...listedChat('clip', 'Clip'), status: { running: false, printed: false, printFiles: 0, lastMs: 1 } }
    const known = { ...older, status: { ...older.status, parts: 1 } }
    localStorage.setItem('m3d.chats', JSON.stringify({ pairing: computer.id, chats: [known] }))
    const files = vi.fn(() => new Response('', { status: 502 }))
    computerAnswers(() => Response.json([older]), { '/api/v1/chats/clip/files': files })
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    await waitFor(() => expect(files).toHaveBeenCalled())
    fireEvent.click(button('Library'))
    expect(button('Clip')).toBeTruthy()
  })

  it('does not call an older design empty when its files could not be read', async () => {
    const older = { ...listedChat('clip', 'Clip'), status: { running: false, printed: false, printFiles: 0, lastMs: 0 } }
    localStorage.setItem('m3d.chats', JSON.stringify({ pairing: computer.id, chats: [older] }))
    computerAnswers(() => Response.json([older]), { '/api/v1/chats/clip/files': () => new Response('', { status: 502 }) })
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    await screen.findByRole('button', { name: /Refresh, Synced/ })
    expect(button('Clip').textContent).not.toContain('No model yet')
    expect(button('Clip').textContent).not.toContain('undefined')
  })

  it('recovers a lost answer after a second tap and relaunch, opening the one message', async () => {
    const revisions: number[] = []
    let drafts = 0
    let online = true
    let recover = false
    const clip = listedChat('desk-clip', 'Desk cable clip')
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (!online) throw new TypeError('Disconnected')
      const path = url.replace('m3dremote://localhost/api/v1', '')
      if (path === '/chats') return Response.json(revisions.length ? [clip] : [])
      if (path === '/new/draft' && init?.method === 'PUT') {
        expect(JSON.parse(String(init.body))).toEqual({ text: deskClip.entries[0].text, pictures: [] })
        return Response.json({ rev: ++drafts })
      }
      if (path === '/new/send' && init?.method === 'POST') {
        revisions.push(JSON.parse(String(init.body)).rev)
        if (!recover) {
          online = false
          throw new TypeError('Lost answer')
        }
        return Response.json({ project: created })
      }
      if (path === '/chats/desk-clip') return Response.json(deskClip)
      return Response.json([])
    })
    const field = await start()
    fireEvent.change(field, { target: { value: deskClip.entries[0].text } })
    const make = await screen.findByRole('button', { name: 'Make it' })
    await waitFor(() => expect(make.hasAttribute('disabled')).toBe(false))
    fireEvent.click(make)
    fireEvent.click(make)
    await waitFor(() => expect(revisions).toEqual([1]))
    await screen.findByRole('button', { name: 'Check delivery' })
    expect(screen.getAllByText(deskClip.entries[0].text)).toHaveLength(1)
    cleanup()
    stream.heard = null
    online = recover = true
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    fireEvent.click(await screen.findByRole('button', { name: 'New design' }))
    await screen.findByRole('button', { name: 'Design menu' })
    expect(await screen.findAllByText(deskClip.entries[0].text)).toHaveLength(1)
    expect(revisions).toEqual([1, 1])
    expect(drafts).toBe(1)
    await waitFor(() => expect(kept.size).toBe(0))
  })
})

describe('first run', () => {
  it('shows the local model, requirements and Mac labels, and restores focus from help and pairing', async () => {
    answer({ paired_computer: null })
    render(<MobileApp />)
    await screen.findByText('Design a 3D print from your phone.')
    expect(screen.getByText('Describe what you need. Your Mac builds the model and prepares a print file.')).toBeTruthy()
    expect(screen.getByText('Needs your Mac and the Tailscale app.')).toBeTruthy()
    expect(viewer.loads[viewer.loads.length - 1]).toMatch(/^data:model\/stl;.*#\/bracket.stl$/)
    await startPairing()
    expect(document.activeElement).toBe(screen.getByText('Show the pairing code'))
    expect(screen.getByRole('list').textContent).toMatch(/Tailscale.*Settings.*Phone and tablet.*Pair a device.*5 minutes.*New code/)
    fireEvent.click(button('Get help finding the code'))
    expect(screen.getAllByRole('listitem')).toHaveLength(4)
    expect(screen.getByRole('list').textContent).toMatch(/Terminal.*Return.*Tailscale.*Check again/)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.activeElement).toBe(button('Get help finding the code'))
    fireEvent.click(button('Back'))
    expect(document.activeElement).toBe(button('Pair your Mac'))
  })

  it('keeps the saved pairing error and lets the same Mac pair again', async () => {
    invoke.mockRejectedValueOnce({ kind: 'keychain', message: 'The Keychain refused the pairing. Locked.' })
    answer({ pair: computer })
    render(<MobileApp />)
    expect((await screen.findByRole('alert')).textContent).toBe('The Keychain refused the pairing. Locked.')
    await startPairing()
    qrText.value = link
    choosePicture()
    await screen.findByText('Desk cable clip')
  })

  it('offers Settings when access is off and Photos when no camera is available', async () => {
    answer({ paired_computer: null })
    scanner.checkPermissions.mockResolvedValueOnce('prompt').mockResolvedValueOnce('granted')
    scanner.requestPermissions.mockResolvedValue('denied')
    scanner.scan.mockRejectedValue({ message: 'No camera available on this device (e.g., iOS Simulator)' })
    scanner.openAppSettings.mockResolvedValue(undefined)
    render(<MobileApp />)
    await startPairing()
    fireEvent.click(button('Scan pairing code'))
    await screen.findByText('Camera access is off')
    fireEvent.click(button('Open device settings'))
    expect(scanner.openAppSettings).toHaveBeenCalledOnce()
    fireEvent.click(button('Back'))
    fireEvent.click(button('Scan pairing code'))
    await screen.findByText('No camera available')
    expect(button('Choose code from Photos')).toBeTruthy()
    expect(screen.queryByText('Open device settings')).toBeNull()
  })

  it.each([
    ['invalid', 'This isn’t a pairing code', 'Scan pairing code'],
    ['codeRefused', 'This code didn’t work', 'Scan new code'],
    ['unreachable', 'Can’t reach your Mac', 'Get pairing help'],
    ['keychain', 'Couldn’t save the pairing', 'Return to pairing'],
    ['other', 'The computer refused to pair (500).', 'Return to pairing'],
  ])('recovers from %s using the kind, even with the same words', async (kind, heading, action) => {
    invoke.mockImplementation(async (command) => {
      if (command === 'pair') throw { kind, message: 'The computer refused to pair (500).' }
      return command === 'pairing_attempt' ? 7 : null
    })
    render(<MobileApp />)
    await startPairing()
    qrText.value = link
    choosePicture()
    await screen.findByText(heading)
    expect(button(action)).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.activeElement).toBe(button('Choose code from Photos'))
  })

  it('returns from offline help to the code instructions', async () => {
    answer({ paired_computer: null })
    render(<MobileApp />)
    await startPairing()
    qrText.value = link
    invoke.mockResolvedValueOnce(0).mockRejectedValueOnce({ kind: 'unreachable', message: 'No answer' })
    choosePicture()
    fireEvent.click(await screen.findByText('Get pairing help'))
    fireEvent.click(button('Return to pairing'))
    expect(screen.getByText('Show the pairing code')).toBeTruthy()
  })

  it('ignores a late scan after choosing Photos and a late photo after Cancel', async () => {
    answer({ paired_computer: null, pair: computer })
    let scanned!: (code: { content: string }) => void
    let read!: (code: string) => void
    scanner.checkPermissions.mockResolvedValue('granted')
    scanner.scan.mockReturnValue(new Promise((resolve) => (scanned = resolve)))
    scanner.cancel.mockResolvedValue(undefined)
    render(<MobileApp />)
    await startPairing()
    fireEvent.click(button('Scan pairing code'))
    await waitFor(() => expect(scanner.scan).toHaveBeenCalledOnce())
    fireEvent.click(button('Choose code from Photos'))
    qrText.value = new Promise<string>((resolve) => (read = resolve))
    choosePicture()
    fireEvent.click(button('Cancel'))
    await act(async () => { scanned({ content: link }); read(link) })
    expect(scanner.cancel).toHaveBeenCalledOnce()
    expect(invoke).not.toHaveBeenCalledWith('pair', expect.anything())
    expect(button('Scan pairing code')).toBeTruthy()
  })

  const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))

  // The tap lands while `pair` is being called, before "Connecting to your Mac" is drawn.
  it.each([
    ['Close on the camera', 'camera', () => button('Close').click()],
    ['Escape on the camera', 'camera', escape],
    ['Choose code from Photos on the camera', 'camera', () => button('Choose code from Photos').click()],
    ['Cancel under a picture', 'picture', () => button('Cancel').click()],
    ['Escape under a picture', 'picture', escape],
  ])('cancels a code sent in the same instant as %s', async (_, source, tap) => {
    invoke.mockImplementation(async (command) => {
      if (command === 'pairing_attempt') return 7
      if (command === 'cancel_pair') return { computer: null, codeSent: false }
      if (command !== 'pair') return null
      tap()
      return new Promise(() => {})
    })
    scanner.checkPermissions.mockResolvedValue('granted')
    scanner.scan.mockResolvedValue({ content: link })
    render(<MobileApp />)
    await startPairing()
    if (source === 'camera') fireEvent.click(button('Scan pairing code'))
    else {
      qrText.value = link
      choosePicture()
    }

    await waitFor(() => expect(invoke).toHaveBeenCalledWith('cancel_pair', { attempt: 7 }))
    expect(await screen.findByText('Show the pairing code')).toBeTruthy()
    expect(screen.queryByText('Connecting to your Mac')).toBeNull()
  })

  it('shows a pairing that was saved before Cancel reached it, even after a second tap', async () => {
    let answerCancel!: (cancelled: unknown) => void
    invoke.mockImplementation(async (command) => {
      if (command === 'pairing_attempt') return 7
      if (command === 'cancel_pair') return new Promise((resolve) => (answerCancel = resolve))
      if (command === 'pair') return new Promise(() => {})
      return null
    })
    render(<MobileApp />)
    await startPairing()
    qrText.value = link
    choosePicture()
    fireEvent.click(await screen.findByText('Cancel'))
    fireEvent.keyDown(document, { key: 'Escape' })
    await act(async () => answerCancel({ computer, codeSent: true }))

    expect(await screen.findByText('Desk cable clip')).toBeTruthy()
  })

  const codesSent = () => invoke.mock.calls.filter(([command]) => command === 'pair')

  /** A device whose code goes out and gets no answer, and whose Cancel Rust answers only when the test says. */
  function slowToCancel(whenSent = () => {}) {
    let answerCancel!: (cancelled: unknown) => void
    invoke.mockImplementation(async (command) => {
      if (command === 'pairing_attempt') return 7
      if (command === 'cancel_pair') return new Promise((resolve) => (answerCancel = resolve))
      if (command !== 'pair') return null
      if (codesSent().length === 1) whenSent()
      return new Promise(() => {})
    })
    return (cancelled: unknown) => act(async () => answerCancel(cancelled))
  }

  it('says it is stopping, offers nothing, and ignores a second Cancel, Back or Escape until Cancel has ended', async () => {
    const answerCancel = slowToCancel()
    render(<MobileApp />)
    await startPairing()
    qrText.value = link
    choosePicture()
    fireEvent.click(await screen.findByText('Cancel'))

    for (const again of screen.queryAllByRole('button')) fireEvent.click(again)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('heading', { name: 'Stopping the pairing' })).toBeTruthy()
    expect(screen.queryAllByRole('button')).toEqual([])

    await answerCancel({ computer: null, codeSent: true })
    expect(screen.getByText('Show the pairing code')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toMatch(/may list this iPhone/)
    expect(invoke.mock.calls.filter(([command]) => command === 'cancel_pair')).toHaveLength(1)
  })

  it.each([
    ['reads it once the pairing has stopped', null, 2, 'Connecting to your Mac'],
    ['drops it when the phone turned out to be paired', computer, 1, 'Desk cable clip'],
  ])('holds a picture chosen while Cancel is on its way, then %s', async (_, saved, codes, shown) => {
    const answerCancel = slowToCancel()
    render(<MobileApp />)
    await startPairing()
    qrText.value = link
    choosePicture()
    fireEvent.click(await screen.findByText('Cancel'))

    choosePicture()
    expect(codesSent()).toHaveLength(1)
    await answerCancel({ computer: saved, codeSent: true })

    expect(await screen.findByText(shown)).toBeTruthy()
    expect(codesSent()).toHaveLength(codes)
  })

  it('reads a picture chosen in the same instant as a scanned code went out, once that pairing has stopped', async () => {
    const answerCancel = slowToCancel(() => button('Choose code from Photos').click())
    scanner.checkPermissions.mockResolvedValue('granted')
    scanner.scan.mockResolvedValue({ content: link })
    render(<MobileApp />)
    await startPairing()
    fireEvent.click(button('Scan pairing code'))
    await screen.findByText(/Stopping the pairing|Connecting to your Mac/)

    qrText.value = link
    choosePicture()
    await answerCancel({ computer: null, codeSent: false })

    await waitFor(() => expect(codesSent()).toHaveLength(2))
  })

  const pairingScreen = () => render(<Pairing savedError={null} onDemo={() => {}} onPaired={() => {}} />)

  it('closes the scanner when the pairing screen goes away', async () => {
    scanner.checkPermissions.mockResolvedValue('granted')
    scanner.scan.mockReturnValue(new Promise(() => {}))
    scanner.cancel.mockResolvedValue(undefined)
    const view = pairingScreen()
    fireEvent.click(button('Pair your Mac'))
    fireEvent.click(button('Scan pairing code'))
    await waitFor(() => expect(scanner.scan).toHaveBeenCalledOnce())

    view.unmount()

    expect(scanner.cancel).toHaveBeenCalledOnce()
  })

  it('opens no camera for a pairing screen that went away while iOS asked for it', async () => {
    let allow!: (state: string) => void
    scanner.checkPermissions.mockReturnValue(new Promise((resolve) => (allow = resolve)))
    const view = pairingScreen()
    fireEvent.click(button('Pair your Mac'))
    fireEvent.click(button('Scan pairing code'))

    view.unmount()
    await act(async () => allow('granted'))

    expect(scanner.scan).not.toHaveBeenCalled()
  })

  it.each([
    ['went out', true],
    ['never left this device', false],
  ])('after Cancel, says what to do on the Mac only when the code %s', async (_, codeSent) => {
    invoke.mockImplementation(async (command) => {
      if (command === 'pairing_attempt') return 7
      if (command === 'cancel_pair') return { computer: null, codeSent }
      if (command === 'pair') return new Promise(() => {})
      return null
    })
    render(<MobileApp />)
    await startPairing()
    qrText.value = link
    choosePicture()
    fireEvent.click(await screen.findByText('Cancel'))
    await screen.findByText('Show the pairing code')

    expect(screen.queryByRole('alert')?.textContent ?? null).toBe(
      codeSent ? 'Your Mac may list this iPhone. In Settings on your Mac, select Phone and tablet, choose Forget beside it, then New code.' : null,
    )
  })

  it('calls a code with nothing in it a wrong code, and pairs with nothing', async () => {
    answer({ paired_computer: null })
    scanner.checkPermissions.mockResolvedValue('granted')
    scanner.scan.mockResolvedValue({})
    render(<MobileApp />)
    await startPairing()
    fireEvent.click(button('Scan pairing code'))

    expect(await screen.findByText('This isn’t a pairing code')).toBeTruthy()
    expect(invoke).not.toHaveBeenCalledWith('pair', expect.anything())
  })

  it('cancels the attempt being redeemed and ignores its late answer during a retry', async () => {
    let finish!: (computer: unknown) => void
    const first = new Promise((resolve) => (finish = resolve))
    let attempts = 0
    invoke.mockImplementation(async (command) => {
      if (command === 'pairing_attempt') return ++attempts
      if (command === 'pair') return attempts === 1 ? first : computer
      return command === 'cancel_pair' ? { computer: null, codeSent: false } : null
    })
    render(<MobileApp />)
    await startPairing()
    qrText.value = link
    choosePicture()
    fireEvent.click(await screen.findByText('Cancel'))
    await screen.findByText('Show the pairing code')
    expect(invoke).toHaveBeenCalledWith('cancel_pair', { attempt: 1 })
    await act(async () => finish(computer))
    expect(button('Scan pairing code')).toBeTruthy()
    choosePicture()
    await screen.findByText('Desk cable clip')
  })
})

describe('MobileApp', () => {
  it('drops a chat list that an unfinished Forget left when the launch finds no pairing', async () => {
    localStorage.setItem('m3d.chats', JSON.stringify({ pairing: 'a70bf50e531ce1a8', chats: [] }))
    answer({ paired_computer: null })
    render(<MobileApp />)
    await screen.findByText('Pair your Mac')
    expect(localStorage.getItem('m3d.chats')).toBeNull()
  })

  it('pairs with the computer in a picture of its code, then lists that computer’s chats', async () => {
    answer({ paired_computer: null, pair: computer })
    render(<MobileApp />)
    await startPairing()

    qrText.value = link
    choosePicture()

    expect(await screen.findByText('Desk cable clip')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Designs' })).toBeTruthy()
    expect(invoke).toHaveBeenCalledWith('pair', { link, device: 'iPhone', attempt: 7 })
    const nav = screen.getByRole('navigation')
    expect(within(nav).getAllByRole('button').map((button) => button.textContent)).toEqual(['Designs', 'Library', 'Settings'])
    expect(within(nav).getByText('Designs').closest('button')?.getAttribute('aria-current')).toBe('page')
    expect(button('New design')).toBeTruthy()
    expect(screen.queryByText(/designs start on your Mac/i)).toBeNull()
    fireEvent.click(within(nav).getByText('Settings'))
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy()
    expect(button('Paired Mac')).toBeTruthy()
    expect(screen.getByText('Studio Mac')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
  }, 10_000)

  it('says so when a picture holds no code, and pairs with nothing', async () => {
    answer({ paired_computer: null })
    render(<MobileApp />)
    await startPairing()

    choosePicture()

    await screen.findByText('No code in this picture')
    expect(button('Choose another picture')).toBeTruthy()
    expect(invoke).not.toHaveBeenCalledWith('pair', expect.anything())
  })

  it('opens on the paired computer’s chats after a relaunch, with no new pairing', async () => {
    answer({ paired_computer: computer })
    render(<MobileApp />)

    expect(await screen.findByText('Desk cable clip')).toBeTruthy()
    expect(screen.queryByText('Pair your Mac')).toBeNull()
  })

  it('redeems one code at a time, so a second picture during pairing pairs nothing more', async () => {
    let paired: (computer: unknown) => void = () => {}
    invoke.mockImplementation(async (command: string) => (command === 'pair' ? new Promise((resolve) => (paired = resolve)) : null))
    render(<MobileApp />)
    await startPairing()

    qrText.value = link
    choosePicture()
    await screen.findByText('Connecting to your Mac')
    choosePicture()
    paired(computer)

    expect(await screen.findByText('Desk cable clip')).toBeTruthy()
    expect(invoke.mock.calls.filter(([command]) => command === 'pair')).toHaveLength(1)
  })

  it('offers Load again when the computer answers an error with no words', async () => {
    answer({ paired_computer: computer })
    computerAnswers(() => new Response('', { status: 503 }))
    render(<MobileApp />)
    expect(await screen.findByText(/The computer answered 503\./)).toBeTruthy()

    computerAnswers(chats)
    fireEvent.click(screen.getByRole('button', { name: 'Load again' }))
    expect(await screen.findByText('Desk cable clip')).toBeTruthy()
  })

  it('shows why a picture could not be read, instead of saying it holds no code', async () => {
    answer({ paired_computer: null })
    render(<MobileApp />)
    await startPairing()

    qrText.value = new Error('This device could not read the picture.')
    choosePicture()

    expect((await screen.findByRole('alert')).textContent).toBe('This device could not read the picture.')
  })

  it('starts no scan and redeems nothing after Cancel while iOS asks for the camera', async () => {
    answer({ paired_computer: null })
    let allow: (state: string) => void = () => {}
    scanner.checkPermissions.mockReturnValue(new Promise((resolve) => (allow = resolve)))
    render(<MobileApp />)

    await startPairing()
    fireEvent.click(button('Scan pairing code'))
    fireEvent.click(button('Close'))
    allow('prompt')

    expect(await screen.findByRole('button', { name: 'Scan pairing code' })).toBeTruthy()
    expect(scanner.scan).not.toHaveBeenCalled()
    expect(scanner.requestPermissions).not.toHaveBeenCalled()
    expect(invoke).not.toHaveBeenCalledWith('pair', expect.anything())
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows the transcript when the model files fail to load, and reads them again from Try again beside the error', async () => {
    answerWithDrafts({ paired_computer: computer })
    let broken = true
    computerAnswers(chats, {
      '/api/v1/chats/desk-clip': () => Response.json(deskClip),
      '/api/v1/chats/desk-clip/files': () =>
        broken ? new Response('A folder could not be read.', { status: 500 }) : Response.json([{ rel: 'clip.stl', size: 1000, modifiedMs: 1 }]),
    })
    render(<MobileApp />)
    const opens = await screen.findByRole('button', { name: 'Desk cable clip' })
    // The chat reads the computer once the link is up.
    await linkIs({ kind: 'connected' })
    fireEvent.click(opens)

    expect(await screen.findByText('Make a clip that holds a cable on the edge of my desk.')).toBeTruthy()
    const note = await screen.findByText(/^The model files did not load\. A folder could not be read\./)

    broken = false
    fireEvent.click(within(note).getByRole('button', { name: 'Try again' }))
    fireEvent.click(await screen.findByRole('button', { name: 'View model' }))
    await waitFor(() => expect(viewer.loads[viewer.loads.length - 1]).toContain('/files/clip.stl?v=1'))
    expect(screen.queryByRole('button', { name: 'clip.stl' })).toBeNull()
  }, 10_000)

  it('keeps one viewer through a full screen visit', async () => {
    answerWithDrafts({ paired_computer: computer })
    computerAnswers(chats, {
      '/api/v1/chats/desk-clip': () => Response.json(deskClip),
      '/api/v1/chats/desk-clip/files': () => Response.json([{ rel: 'clip.stl', size: 1000, modifiedMs: 1 }]),
    })
    render(<MobileApp />)
    const opens = await screen.findByRole('button', { name: 'Desk cable clip' })
    await linkIs({ kind: 'connected' })
    fireEvent.click(opens)
    const preview = await screen.findByTestId('model-view')
    fireEvent.click(screen.getByRole('button', { name: 'View model' }))
    expect(screen.getByTestId('model-view')).toBe(preview)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.getByTestId('model-view')).toBe(preview)
  })

  it('keeps the model on screen when a reread of the files fails, with the error above it', async () => {
    answerWithDrafts({ paired_computer: computer })
    let broken = false
    computerAnswers(chats, {
      '/api/v1/chats/desk-clip': () => Response.json(deskClip),
      '/api/v1/chats/desk-clip/files': () =>
        broken ? new Response('A folder could not be read.', { status: 500 }) : Response.json([{ rel: 'clip.stl', size: 1000, modifiedMs: 1 }]),
    })
    render(<MobileApp />)
    const opens = await screen.findByRole('button', { name: 'Desk cable clip' })
    await linkIs({ kind: 'connected' })
    fireEvent.click(opens)
    expect(await screen.findByTestId('model-view')).toBeTruthy()

    // The link drops and comes back, which reads the files again, and that read fails.
    broken = true
    await linkIs({ kind: 'offline', detail: 'The computer did not answer.' })
    await linkIs({ kind: 'connected' })
    expect(await screen.findByText(/^The model files did not load\. A folder could not be read\./)).toBeTruthy()
    expect(screen.getByTestId('model-view')).toBeTruthy()
  })

  it('never fetches a model the list says is too large, and opens the newest one that fits', async () => {
    answerWithDrafts({ paired_computer: computer })
    const fetched: string[] = []
    const files = [
      { rel: 'huge.stl', size: PREVIEW_LIMIT + 1, modifiedMs: 2 },
      { rel: 'clip.stl', size: 1000, modifiedMs: 1 },
    ]
    computerAnswers(chats, {
      '/api/v1/chats/desk-clip': () => Response.json(deskClip),
      '/api/v1/chats/desk-clip/files': () => Response.json(files),
    })
    const listed = globalThis.fetch
    vi.stubGlobal('fetch', async (url: string) => {
      fetched.push(url)
      return listed(url)
    })
    render(<MobileApp />)
    const opens = await screen.findByRole('button', { name: 'Desk cable clip' })
    // The chat reads the computer once the link is up.
    await linkIs({ kind: 'connected' })
    fireEvent.click(opens)

    fireEvent.click(await screen.findByRole('button', { name: 'View model' }))
    expect(await screen.findByRole('button', { name: 'clip.stl', pressed: true })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'huge.stl' }))

    expect(await screen.findByText('huge.stl is too large to show on this device (over 64 MB).')).toBeTruthy()
    // jsdom has no WebGL, so a mounted viewer would never fetch: the viewer must not mount at all.
    expect(screen.queryByTestId('model-view')).toBeNull()
    expect(fetched.filter((url) => url.endsWith('/files/huge.stl'))).toEqual([])

    // A turn that ends reads the files again, and the person's pick stays.
    const filesReads = () => fetched.filter((url) => url.endsWith('/desk-clip/files')).length
    const before = filesReads()
    await linkIs({ kind: 'event', event: { type: 'chat', ...deskClip, entries: [...deskClip.entries, { id: 2, kind: 'assistant', text: 'Done.', calls: [], model: { provider: 'faux', modelId: 'faux-a' } }], seq: 9 } })
    await waitFor(() => expect(filesReads()).toBe(before + 1))
    expect(screen.getByText('huge.stl is too large to show on this device (over 64 MB).')).toBeTruthy()
    expect(screen.queryByTestId('model-view')).toBeNull()
  })

  it('opens the agent’s newest model, not a newer one the person attached, as the desktop’s Model view does', async () => {
    answerWithDrafts({ paired_computer: computer })
    let files = [
      { rel: 'refs/draft-5/theirs.stl', size: 1000, modifiedMs: 3 },
      { rel: 'clip.stl', size: 1000, modifiedMs: 2 },
      { rel: 'refs/draft-4/huge.stl', size: PREVIEW_LIMIT + 1, modifiedMs: 1 },
    ]
    computerAnswers(chats, {
      '/api/v1/chats/desk-clip': () => Response.json(deskClip),
      '/api/v1/chats/desk-clip/files': () => Response.json(files),
    })
    render(<MobileApp />)
    const opens = await screen.findByRole('button', { name: 'Desk cable clip' })
    await linkIs({ kind: 'connected' })
    fireEvent.click(opens)

    fireEvent.click(await screen.findByRole('button', { name: 'View model' }))
    expect(await screen.findByRole('button', { name: 'clip.stl', pressed: true })).toBeTruthy()
    // The person’s own file stays in the list to pick.
    expect(screen.getByRole('button', { name: 'refs/draft-5/theirs.stl', pressed: false })).toBeTruthy()

    // With no model of the agent’s, the person’s newest file that fits is shown, so the list and viewer stay.
    files = files.filter((f) => f.rel !== 'clip.stl')
    await linkIs({ kind: 'offline', detail: 'The computer did not answer.' })
    await linkIs({ kind: 'connected' })
    expect(await screen.findByRole('button', { name: 'refs/draft-5/theirs.stl', pressed: true })).toBeTruthy()
  })

  it('refuses the same answer size in Rust as the window does', () => {
    expect(remoteRs).toContain(`const ANSWER_LIMIT: usize = ${PREVIEW_LIMIT / (1024 * 1024)} * 1024 * 1024;`)
  })

  it('shows a chat list read that fails while the link is up, and reads it again on Load again', async () => {
    answer({ paired_computer: computer })
    computerAnswers(() => new Response('The computer did not answer. connection reset', { status: 502 }))
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    expect(await screen.findByText(/connection reset/)).toBeTruthy()

    computerAnswers(chats)
    fireEvent.click(screen.getByRole('button', { name: 'Load again' }))
    expect(await screen.findByText('Desk cable clip')).toBeTruthy()
  })

  it('shows a chat list read that fails with an empty answer while the link is up, with Load again', async () => {
    answer({ paired_computer: computer })
    // Tailscale answers this way for a Mac with the app closed.
    computerAnswers(() => new Response('', { status: 502 }))
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    expect(await screen.findByText('Your Mac did not answer. Open Materialize 3D on it, and check that Tailscale is on.')).toBeTruthy()

    computerAnswers(chats)
    fireEvent.click(screen.getByRole('button', { name: 'Load again' }))
    expect(await screen.findByText('Desk cable clip')).toBeTruthy()
  })

  it('shows a transcript read that fails while the link is up, and reads it again on Try again', async () => {
    answerWithDrafts({ paired_computer: computer })
    let reached = false
    computerAnswers(chats, {
      '/api/v1/chats/desk-clip': () => (reached ? Response.json(deskClip) : new Response('The computer did not answer. connection reset', { status: 502 })),
      '/api/v1/chats/desk-clip/files': () => Response.json([]),
    })
    render(<MobileApp />)
    const opens = await screen.findByRole('button', { name: 'Desk cable clip' })
    await linkIs({ kind: 'connected' })
    fireEvent.click(opens)
    expect(await screen.findByText(/connection reset/)).toBeTruthy()

    reached = true
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Make a clip that holds a cable on the edge of my desk.')).toBeTruthy()
  })

  it('stops the model download in Rust whenever its viewer goes away: a too-large file, then leaving the chat', async () => {
    answerWithDrafts({ paired_computer: computer })
    const files = [
      { rel: 'clip.stl', size: 1000, modifiedMs: 2 },
      { rel: 'huge.stl', size: PREVIEW_LIMIT + 1, modifiedMs: 1 },
    ]
    computerAnswers(chats, {
      '/api/v1/chats/desk-clip': () => Response.json(deskClip),
      '/api/v1/chats/desk-clip/files': () => Response.json(files),
    })
    const stops = () => invoke.mock.calls.filter(([command]) => command === 'stop_model_reads').length
    render(<MobileApp />)
    const opens = await screen.findByRole('button', { name: 'Desk cable clip' })
    // The chat reads the computer once the link is up.
    await linkIs({ kind: 'connected' })
    fireEvent.click(opens)
    expect(await screen.findByTestId('model-view')).toBeTruthy()
    expect(stops()).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: 'View model' }))

    fireEvent.click(screen.getByRole('button', { name: 'huge.stl' }))
    await screen.findByText('huge.stl is too large to show on this device (over 64 MB).')
    expect(stops()).toBe(1)

    fireEvent.click(screen.getByRole('button', { name: 'clip.stl' }))
    expect(await screen.findByTestId('model-view')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByRole('button', { name: 'Designs' }))
    expect(await screen.findByRole('button', { name: 'Desk cable clip' })).toBeTruthy()
    expect(stops()).toBe(2)
  })

  it('keeps the model download going when the person switches to another file the viewer can show', async () => {
    answerWithDrafts({ paired_computer: computer })
    const files = [
      { rel: 'clip.stl', size: 1000, modifiedMs: 2 },
      { rel: 'clip-v2.stl', size: 1000, modifiedMs: 1 },
    ]
    computerAnswers(chats, {
      '/api/v1/chats/desk-clip': () => Response.json(deskClip),
      '/api/v1/chats/desk-clip/files': () => Response.json(files),
    })
    render(<MobileApp />)
    const opens = await screen.findByRole('button', { name: 'Desk cable clip' })
    await linkIs({ kind: 'connected' })
    fireEvent.click(opens)
    expect(await screen.findByTestId('model-view')).toBeTruthy()

    fireEvent.click(await screen.findByRole('button', { name: 'View model' }))
    fireEvent.click(screen.getByRole('button', { name: 'clip-v2.stl' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'clip-v2.stl' }).getAttribute('aria-pressed')).toBe('true'))
    expect(invoke.mock.calls.filter(([command]) => command === 'stop_model_reads')).toEqual([])
  })

  it('shows a chat made on the computer meanwhile, after a chat and after Refresh', async () => {
    answerWithDrafts({ paired_computer: computer })
    let listed = [listedChat('desk-clip', 'Desk cable clip')]
    computerAnswers(() => Response.json(listed.map(asListed)), { '/api/v1/chats/desk-clip': () => Response.json(deskClip) })
    render(<MobileApp />)
    const opens = await screen.findByRole('button', { name: 'Desk cable clip' })
    // The chat reads the computer once the link is up.
    await linkIs({ kind: 'connected' })
    fireEvent.click(opens)
    await screen.findByText('Make a clip that holds a cable on the edge of my desk.')

    listed = [listedChat('hook', 'Wall hook'), ...listed]
    fireEvent.click(screen.getByRole('button', { name: 'Designs' }))
    expect(await screen.findByRole('button', { name: 'Wall hook' })).toBeTruthy()

    listed = [listedChat('stand', 'Phone stand'), ...listed]
    fireEvent.click(screen.getByRole('button', { name: /^Refresh/ }))
    expect(await screen.findByRole('button', { name: 'Phone stand' })).toBeTruthy()
  })

  it('describes each design using the Mac’s status and local calendar day', async () => {
    const now = new Date(2026, 6, 8, 12).getTime()
    vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(now)
    const minute = 60_000
    const day = 1440 * minute
    const status = { running: false, printed: false, printFiles: 0, parts: 0, lastMs: now }
    const listed = [
      { ...listedChat('hook', 'Wall hook'), status: { ...status, running: true, printed: true, parts: 1 } },
      { ...listedChat('tray', 'Tray'), status: { ...status, lastMs: now - 5 * minute } },
      { ...listedChat('stand', 'Phone stand'), status: { ...status, printed: true, printFiles: 1, parts: 2, lastMs: now - 180 * minute } },
      { ...listedChat('cup', 'Pen cup'), status: { ...status, printFiles: 2, lastMs: now - 13 * 60 * minute } },
      { ...listedChat('clip', 'Desk clip'), status: { ...status, printFiles: 1, lastMs: now - 2 * day } },
      { ...listedChat('box', 'Box'), status: { ...status, parts: 2, lastMs: now - 7 * day } },
    ]
    answer({ paired_computer: computer })
    computerAnswers(() => Response.json(listed))
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    const list = within(await screen.findByRole('list'))
    expect(list.getAllByRole('button')).toEqual(listed.map(({ title }) => list.getByRole('button', { name: title })))
    for (const [name, description] of [
      ['Wall hook', 'Working Just now'],
      ['Tray', 'No model yet 5 min ago'],
      ['Phone stand', 'Printed · you marked it 3 hr ago'],
      ['Pen cup', 'Ready to print · 2 print files Yesterday'],
      ['Desk clip', 'Ready to print · print file made Mon'],
      ['Box', 'Model made · no print file yet Jul 1'],
    ]) expect(list.getByRole('button', { name, description })).toBeTruthy()
    expect(screen.queryByText(/draft/i)).toBeNull()
    expect(screen.getByText('Mac connected')).toBeTruthy()
    expect(screen.getByText('Recent designs')).toBeTruthy()
    await linkIs({ kind: 'offline', detail: 'Disconnected' })
    expect(list.getByRole('button', { name: 'Wall hook', description: 'Was working when last seen Just now' })).toBeTruthy()
    expect(screen.getByText('As your Mac left them')).toBeTruthy()
  })

  describe('finding a design', () => {
    const button = (name: string) => screen.getByRole('button', { name })
    const tap = (name: string) => fireEvent.click(button(name))
    const choose = (name: string) => fireEvent.click(screen.getByRole('radio', { name }))
    const filter = (name: string) => {
      tap('Filter designs')
      choose(name)
      tap('Show results')
    }

    it('searches only names, newest first, announces the count and clears either way', async () => {
      const clip = listedChat('clip', 'Café clip')
      const stand = listedChat('stand', 'Cafe stand')
      stand.status.lastMs = Date.now()
      answer({ paired_computer: computer })
      computerAnswers(() => Response.json([stand, clip, listedChat('cafe', 'Tray')]))
      render(<MobileApp />)
      await screen.findByText('Cafe stand')
      tap('Search designs')
      const field = screen.getByRole('searchbox', { name: 'Search designs' })
      expect(screen.getByRole('heading', { name: 'Search designs' })).toBeTruthy()
      expect(document.activeElement).toBe(field)
      expect(field.getAttribute('enterkeyhint')).toBe('search')
      expect(field.getAttribute('autocorrect')).toBe('off')
      expect(screen.queryByRole('button', { name: /clear/i })).toBeNull()
      expect(screen.getAllByRole('listitem')).toHaveLength(3)
      const type = (value: string) => fireEvent.change(field, { target: { value } })
      type('CAFE')
      expect(screen.getByRole('status').textContent).toBe('2 designs')
      expect(within(screen.getByRole('list')).getAllByRole('button')).toEqual([button('Cafe stand'), button('Café clip')])
      fireEvent.click(screen.getByRole('button', { name: /clear/i }))
      expect(screen.getAllByRole('listitem')).toHaveLength(3)
      type('clip.stl')
      expect(screen.getByRole('heading', { name: 'No matches' })).toBeTruthy()
      expect(screen.getByText('Check the spelling or try part of a design name.')).toBeTruthy()
      expect(screen.getByRole('status').textContent).toBe('0 designs')
      tap('Clear search')
      expect(document.activeElement).toBe(field)
      expect(screen.getAllByRole('listitem')).toHaveLength(3)
      tap('Back')
      expect(button('Search designs')).toBeTruthy()
    })

    /** A list of one design that is ready to print and one with no model, with its filter still closed. */
    const twoStandings = async () => {
      const clip = listedChat('clip', 'Desk clip')
      clip.status.printFiles = 1
      answer({ paired_computer: computer })
      computerAnswers(() => Response.json([clip, listedChat('stand', 'Phone stand')]))
      render(<MobileApp />)
      await screen.findByText('Desk clip')
    }

    it('offers every standing, and changes nothing until one is confirmed', async () => {
      await twoStandings()
      tap('Filter designs')
      expect(screen.getByRole('dialog', { name: 'Filter designs' })).toBeTruthy()
      const options = within(screen.getByRole('radiogroup')).getAllByRole('radio')
      expect(options).toEqual(['All designs', 'Working', 'Model made', 'Ready to print', 'Printed', 'No model yet'].map((name) => screen.getByRole('radio', { name })))
      expect(screen.getByRole('radio', { checked: true })).toBe(options[0])
      choose('Printed')
      tap('Close')
      expect(document.activeElement).toBe(button('Filter designs'))
      expect(screen.getAllByRole('listitem')).toHaveLength(2)
    })

    it('shows only the designs of the confirmed standing', async () => {
      await twoStandings()
      filter('Ready to print')
      expect(document.activeElement).toBe(button('Filter designs'))
      expect(screen.getByText('1 design')).toBeTruthy()
      expect(button('Desk clip')).toBeTruthy()
      expect(screen.queryByText('Phone stand')).toBeNull()
    })

    it('keeps the standing across the tabs, and can change or clear it directly', async () => {
      await twoStandings()
      filter('Ready to print')
      tap('Settings')
      tap('Designs')
      tap('Filter designs')
      expect(screen.getByRole('radio', { checked: true, name: 'Ready to print' })).toBeTruthy()
      choose('No model yet')
      tap('Close')
      expect(document.activeElement).toBe(button('Filter designs'))
      tap('Remove the filter Ready to print')
      expect(screen.getAllByRole('listitem')).toHaveLength(2)
      filter('Ready to print')
      filter('No model yet')
      expect(button('Phone stand')).toBeTruthy()
      expect(screen.queryByText('Desk clip')).toBeNull()
      tap('Show all designs')
      expect(screen.getAllByRole('listitem')).toHaveLength(2)
    }, 10_000)

    it('follows a live turn into and out of the chosen standing', async () => {
      const { answers, listed, turn, land } = await heldReads(false)
      await land(answers.length - 1, listed({}))
      filter('Working')
      expect(screen.getByText('No designs are working right now.')).toBeTruthy()
      await turn(true, 1)
      expect(button('Wall hook')).toBeTruthy()
      await turn(false, 2)
      expect(screen.queryByText('Wall hook')).toBeNull()
      tap('Show all designs')
      expect(button('Wall hook')).toBeTruthy()
    })

    it('finds a kept design offline by its name or last standing', async () => {
      const hook = listedChat('hook', 'Wall hook')
      hook.status.running = true
      localStorage.setItem('m3d.chats', JSON.stringify({ pairing: computer.id, chats: [hook, listedChat('clip', 'Cable clip')] }))
      answer({ paired_computer: computer })
      computerAnswers(() => new Response('Unreachable', { status: 502 }))
      render(<MobileApp />)
      await linkIs({ kind: 'offline', detail: 'Disconnected' })
      tap('Search designs')
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'hoo' } })
      expect(screen.getAllByRole('listitem')).toHaveLength(1)
      expect(button('Wall hook')).toBeTruthy()
      tap('Back')
      filter('Working')
      expect(screen.getAllByRole('listitem')).toHaveLength(1)
      expect(within(button('Wall hook')).getByText('Was working when last seen')).toBeTruthy()
      filter('All designs')
      expect(screen.getAllByRole('listitem')).toHaveLength(2)
    })
  })

  it('says a design stopped working, and what it made, when the Mac’s chat event ends its turn', async () => {
    const now = new Date(2026, 6, 8, 12).getTime()
    vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(now)
    const status = { running: true, printed: false, printFiles: 0, parts: 0, lastMs: now }
    let listed = [{ ...listedChat('hook', 'Wall hook'), status }]
    let reads = 0
    answer({ paired_computer: computer })
    computerAnswers(() => {
      reads += 1
      return Response.json(listed)
    })
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    await screen.findByRole('button', { name: 'Wall hook', description: 'Working Just now' })
    const before = reads

    // Every step of a running turn is an event. None but the last changes the row, so none reads the list.
    const turn = { type: 'chat', project: 'hook', entries: [], waiting: null, turn: null, handoffs: [] }
    await linkIs({ kind: 'event', event: { ...turn, running: true, seq: 2 } })
    await linkIs({ kind: 'event', event: { ...turn, running: true, seq: 3 } })
    expect(reads).toBe(before)

    listed = [{ ...listedChat('hook', 'Wall hook'), status: { ...status, running: false, parts: 1 } }]
    await linkIs({ kind: 'event', event: { ...turn, running: false, seq: 4 } })
    await screen.findByRole('button', { name: 'Wall hook', description: 'Model made · no print file yet Just now' })
    expect(reads).toBe(before + 1)
  })

  it('keeps what a turn event said when an older list answer lands after it, and then shows what the turn made', async () => {
    const now = new Date(2026, 6, 8, 12).getTime()
    vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(now)
    const status = { running: false, printed: false, printFiles: 0, parts: 0, lastMs: now }
    const listed = (change: object) => Response.json([{ ...listedChat('hook', 'Wall hook'), status: { ...status, ...change } }])
    const answers: ((response: Response) => void)[] = []
    answer({ paired_computer: computer })
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => answers.push(resolve)))
    localStorage.setItem('m3d.chats', JSON.stringify({ pairing: computer.id, chats: [{ ...listedChat('hook', 'Wall hook'), status }] }))
    render(<MobileApp />)
    await screen.findByRole('button', { name: 'Wall hook' })
    await linkIs({ kind: 'connected' })
    const asked = answers.length
    // The Mac answered while the turn ran. That answer is still on its way when the turn's end is heard.
    await linkIs({ kind: 'event', event: { type: 'chat', project: 'hook', entries: [], waiting: null, turn: null, handoffs: [], running: false, seq: 4 } })
    await act(async () => answers[asked - 1](listed({ running: true })))
    expect(screen.queryByRole('button', { name: 'Wall hook', description: /Working/ })).toBeNull()
    await waitFor(() => expect(answers.length).toBe(asked + 1))
    await act(async () => answers[asked](listed({ parts: 1 })))
    expect(screen.getByRole('button', { name: 'Wall hook', description: 'Model made · no print file yet Just now' })).toBeTruthy()
  })

  /** The list with one design, whose reads the test answers one by one, in any order. */
  async function heldReads(keptList: boolean) {
    vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date(2026, 6, 8, 12))
    const status = { running: false, printed: false, printFiles: 0, parts: 0, lastMs: Date.now() }
    const listed = (change: object) => Response.json([{ ...listedChat('hook', 'Wall hook'), status: { ...status, ...change } }])
    const answers: ((response: Response) => void)[] = []
    answer({ paired_computer: computer })
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => answers.push(resolve)))
    if (keptList) localStorage.setItem('m3d.chats', JSON.stringify({ pairing: computer.id, chats: [{ ...listedChat('hook', 'Wall hook'), status: { ...status, running: true } }] }))
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    const turn = (running: boolean, seq: number) =>
      linkIs({ kind: 'event', event: { type: 'chat', project: 'hook', entries: [], waiting: null, turn: null, handoffs: [], running, seq } })
    const land = (read: number, response: Response) => act(async () => answers[read](response))
    return { answers, listed, turn, land }
  }

  it('reads again when an older answer lands after the read for a finished turn failed', async () => {
    const { answers, listed, turn, land } = await heldReads(true)
    const older = answers.length - 1
    await turn(false, 4)
    await land(older + 1, new Response('List unavailable', { status: 500 }))
    await land(older, listed({ running: true }))
    await waitFor(() => expect(answers.length).toBe(older + 3))
    await land(older + 2, listed({ parts: 1 }))
    expect(screen.getByRole('button', { name: 'Wall hook', description: /^Model made/ })).toBeTruthy()
  })

  it('reads again when that failure and the older answer settle in the same moment', async () => {
    const { answers, listed, turn, land } = await heldReads(true)
    const older = answers.length - 1
    await turn(false, 4)
    await act(async () => {
      answers[older + 1](Response.json({ error: 'List unavailable' }, { status: 500 }))
      answers[older](listed({ running: true }))
    })
    await waitFor(() => expect(answers.length).toBe(older + 3))
    await land(older + 2, listed({ parts: 1 }))
    expect(screen.getByRole('button', { name: 'Wall hook', description: /^Model made/ })).toBeTruthy()
  })

  it('shows what a turn made on a design that was not listed when the turn ran', async () => {
    const { answers, listed, turn, land } = await heldReads(false)
    const older = answers.length - 1
    await turn(true, 2)
    await turn(false, 3)
    await land(older, listed({}))
    const newest = answers.length - 1
    expect(newest).toBeGreaterThan(older)
    await land(newest, listed({ parts: 1 }))
    expect(screen.getByRole('button', { name: 'Wall hook', description: /^Model made/ })).toBeTruthy()
  })

  it('leaves a design as the newest list has it when another design’s turn ends', async () => {
    const status = { running: false, printed: false, printFiles: 0, parts: 0, lastMs: 0 }
    const hook = { ...listedChat('hook', 'Wall hook'), status }
    const cup = { ...listedChat('cup', 'Pen cup'), status: { ...status, running: true } }
    let list = [hook, cup]
    answer({ paired_computer: computer })
    computerAnswers(() => Response.json(list))
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    await screen.findByRole('button', { name: 'Pen cup' })
    const ended = (project: string) => ({ kind: 'event' as const, event: { type: 'chat', project, entries: [], waiting: null, turn: null, handoffs: [], running: false, seq: 4 } })
    await linkIs(ended('hook'))
    // The hook works again, which a list read learns before the turn's own event comes.
    list = [{ ...hook, status: { ...status, running: true } }, cup]
    fireEvent.click(screen.getByRole('button', { name: /^Refresh/ }))
    await screen.findByRole('button', { name: 'Wall hook', description: /^Working/ })
    vi.stubGlobal('fetch', () => new Promise(() => {}))
    await linkIs(ended('cup'))
    expect(screen.getByRole('button', { name: 'Pen cup', description: /^No model yet/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Wall hook', description: /^Working/ })).toBeTruthy()
  })

  it('keeps Search and Filter in place while the list on screen is read again, and after that read fails', async () => {
    answer({ paired_computer: computer })
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    await screen.findByRole('button', { name: 'Desk cable clip' })
    let fail!: () => void
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => (fail = () => resolve(new Response('List unavailable', { status: 500 })))))
    const filter = await screen.findByRole('button', { name: 'Filter designs' })
    filter.focus()
    fireEvent.click(screen.getByRole('button', { name: /^Refresh/ }))
    await screen.findByText('Refreshing')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Filter designs' }))
    expect(screen.getByRole('button', { name: 'Search designs' })).toBeTruthy()
    await act(async () => fail())
    await screen.findByRole('alert')
    expect(screen.getByRole('button', { name: 'Filter designs' }).textContent).toContain('Filter designs')
    expect(screen.getByRole('button', { name: 'Search designs' })).toBeTruthy()
  })

  it('says in a search that the list was not read, and reads it again from there', async () => {
    answer({ paired_computer: computer })
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    fireEvent.click(await screen.findByRole('button', { name: 'Search designs' }))
    computerAnswers(() => new Response('List unavailable', { status: 500 }))
    await linkIs({ kind: 'offline', detail: 'Disconnected' })
    await linkIs({ kind: 'connected' })
    expect((await screen.findByRole('alert')).textContent).toContain('List unavailable')
    computerAnswers(chats)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(screen.getByRole('searchbox')).toBeTruthy()
  })

  it('starts from every design again once the Mac had none', async () => {
    answer({ paired_computer: computer })
    let listed = [listedChat('clip', 'Desk clip')]
    computerAnswers(() => Response.json(listed))
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    fireEvent.click(await screen.findByRole('button', { name: 'Search designs' }))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'clip' } })
    const reread = async () => {
      await linkIs({ kind: 'offline', detail: 'Disconnected' })
      await linkIs({ kind: 'connected' })
    }
    listed = []
    await reread()
    await screen.findByText('Your first design')
    listed = [listedChat('hook', 'Wall hook')]
    await reread()
    expect(await screen.findByRole('button', { name: 'Wall hook' })).toBeTruthy()
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('opens a design found in the Library’s search on its chat, and a tile on its model, and Back returns to the Library', async () => {
    answerWithDrafts({ paired_computer: computer })
    const cup = listedChat('cup', 'Pen cup')
    cup.status.parts = 1
    computerAnswers(() => Response.json([cup, listedChat('hook', 'Wall hook')]))
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    await screen.findByRole('button', { name: 'Wall hook' })
    fireEvent.click(screen.getByRole('button', { name: 'Library' }))
    const library = () => within(screen.getByRole('region', { name: 'Library' }))
    fireEvent.click(library().getByRole('button', { name: 'Search designs' }))
    fireEvent.click(library().getByRole('button', { name: 'Wall hook' }))
    await screen.findByRole('heading', { name: 'Wall hook' })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Library' }))
    fireEvent.click(library().getByRole('button', { name: 'Back' }))
    fireEvent.click(library().getByRole('button', { name: 'Pen cup' }))
    expect(await screen.findByRole('dialog', { name: 'Pen cup' })).toBeTruthy()
  })

  it('says in the Library too that a Forget failed, once', async () => {
    answerWithDrafts({ paired_computer: computer })
    device.forgetFails = 'The Keychain refused to forget the pairing.'
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    await screen.findByRole('button', { name: 'Desk cable clip' })
    fireEvent.click(screen.getByRole('button', { name: 'Library' }))
    await forget()
    await screen.findByText('The Keychain refused to forget the pairing.')
    fireEvent.click(screen.getByRole('button', { name: 'Library' }))
    expect(screen.getAllByText('The Keychain refused to forget the pairing.')).toHaveLength(1)
    device.forgetFails = null
  })

  it('keeps the newest turn event of a design when an older one comes after it', async () => {
    const { listed, turn, land, answers } = await heldReads(true)
    await land(answers.length - 1, listed({ running: true }))
    vi.stubGlobal('fetch', () => new Promise(() => {}))
    await turn(false, 42)
    expect(screen.queryByRole('button', { name: 'Wall hook', description: /^Working/ })).toBeNull()
    const asked = vi.fn(() => new Promise(() => {}))
    vi.stubGlobal('fetch', asked)
    await turn(true, 41)
    expect(screen.queryByRole('button', { name: 'Wall hook', description: /^Working/ })).toBeNull()
    // The late event tells of a turn, so the list is read for what it made.
    expect(asked).toHaveBeenCalledOnce()
    await turn(true, 43)
    expect(screen.getByRole('button', { name: 'Wall hook', description: /^Working/ })).toBeTruthy()
  })

  it('names Refresh by the words on it, so a person can say them', async () => {
    answer({ paired_computer: computer })
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    const refresh = await screen.findByRole('button', { name: 'Refresh, Synced just now' })
    expect(refresh.textContent).toContain('Synced just now')
  })

  it('says why the designs did not load when the Mac refuses this device and no list was kept', async () => {
    answer({ paired_computer: computer })
    computerAnswers(() => Response.json({ error: 'This device is not paired with this computer.' }, { status: 401 }))
    render(<MobileApp />)
    await linkIs({ kind: 'offline', detail: 'The computer refused this device.' })
    expect(await screen.findByText('This device is not paired with this computer.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Load again' })).toBeTruthy()
    expect(screen.queryByText('Your first design')).toBeNull()
  })

  it('ages the times when the app comes back from the background', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] }).setSystemTime(new Date(2026, 6, 8, 12))
    answer({ paired_computer: computer })
    render(<MobileApp />)
    await screen.findByText('Desk cable clip')
    // iOS stops the page's timers in the background, so only the clock moved.
    vi.setSystemTime(new Date(2026, 6, 8, 12, 30))
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    expect(screen.getByRole('button', { name: /^Refresh/ }).textContent).toBe('Synced 30 min ago')
  })

  it('counts minutes across midnight before it says Yesterday', async () => {
    const now = new Date(2026, 6, 8, 0, 3).getTime()
    vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(now)
    const at = (minutes: number) => ({ running: false, printed: false, printFiles: 0, parts: 0, lastMs: now - minutes * 60_000 })
    answer({ paired_computer: computer })
    computerAnswers(() => Response.json([{ ...listedChat('hook', 'Wall hook'), status: at(5) }, { ...listedChat('cup', 'Pen cup'), status: at(120) }]))
    render(<MobileApp />)
    expect(await screen.findByRole('button', { name: 'Wall hook', description: 'No model yet 5 min ago' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Pen cup', description: 'No model yet Yesterday' })).toBeTruthy()
  })

  it('announces a pending read once, and shows a first design only after a successful empty read', async () => {
    answer({ paired_computer: computer })
    let finish!: (response: Response) => void
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => (finish = resolve)))
    render(<MobileApp />)
    expect((await screen.findByRole('status')).textContent).toBe('Loading designs from your Mac')
    expect(screen.getByText('Connecting')).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Refresh/ }).textContent).toBe('Refreshing')
    expect(screen.queryByRole('button', { name: /^(Search|Filter) designs$/ })).toBeNull()
    expect(screen.queryByText('Your first design')).toBeNull()
    finish(Response.json([]))
    await screen.findByText('Your first design')
    expect(screen.queryByRole('button', { name: /^(Search|Filter) designs$/ })).toBeNull()
    expect(screen.getByText('What do you need? Describe it and your Mac builds it.')).toBeTruthy()
    expect(screen.queryByText('Loading designs from your Mac')).toBeNull()
  })

  it('waits for the Mac before treating a saved empty list as current', async () => {
    localStorage.setItem('m3d.chats', JSON.stringify({ pairing: computer.id, chats: [] }))
    answer({ paired_computer: computer })
    computerAnswers(() => new Response('Unreachable', { status: 502 }))
    render(<MobileApp />)
    await screen.findByText('Connecting')
    expect(screen.queryByText('Your first design')).toBeNull()
    await linkIs({ kind: 'offline', detail: 'Disconnected' })
    expect(screen.getByText('Mac offline')).toBeTruthy()
    expect(screen.queryByText('Your first design')).toBeNull()
  })

  it('offers a retry after a failed read and keeps visible designs if a refresh fails', async () => {
    answer({ paired_computer: computer })
    const fail = () => new Response('List unavailable', { status: 500 })
    computerAnswers(fail)
    render(<MobileApp />)
    await screen.findByText("Designs didn't load")
    expect(screen.queryByRole('button', { name: /^(Search|Filter) designs$/ })).toBeNull()
    expect(screen.queryByText('Your first design')).toBeNull()
    computerAnswers(chats)
    fireEvent.click(screen.getByRole('button', { name: 'Load again' }))
    await screen.findByText('Desk cable clip')
    computerAnswers(fail)
    fireEvent.click(screen.getByRole('button', { name: /^Refresh/ }))
    expect((await screen.findByRole('alert')).textContent).toContain('List unavailable')
    expect(screen.getByText('Desk cable clip')).toBeTruthy()
    computerAnswers(() => Response.json([]))
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText('Your first design')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('ages the sync time while the screen stays open, then shows a refresh in progress', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] }).setSystemTime(new Date(2026, 6, 8, 12))
    answer({ paired_computer: computer })
    render(<MobileApp />)
    await screen.findByText('Desk cable clip')
    act(() => {
      vi.advanceTimersByTime(300_000)
    })
    const refresh = screen.getByRole('button', { name: /^Refresh/ })
    expect(refresh.textContent).toBe('Synced 5 min ago')
    vi.stubGlobal('fetch', () => new Promise(() => {}))
    fireEvent.click(refresh)
    expect(refresh.textContent).toBe('Refreshing')
    expect(screen.getByText('Desk cable clip')).toBeTruthy()
  })

  it('keeps the last successful read time across a relaunch, then drops it with the pairing', async () => {
    const now = new Date(2026, 6, 8, 12).getTime()
    vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(now)
    answer({ paired_computer: computer })
    render(<MobileApp />)
    await screen.findByText('Desk cable clip')
    expect(JSON.parse(localStorage.getItem('m3d.chats')!)).toMatchObject({ pairing: computer.id, readMs: now })
    expect(screen.getByRole('button', { name: /^Refresh/ }).textContent).toBe('Synced just now')
    cleanup()
    stream.heard = null
    vi.setSystemTime(now + 600_000)
    computerAnswers(() => new Response('Unreachable', { status: 502 }))
    render(<MobileApp />)
    await linkIs({ kind: 'offline', detail: 'Disconnected' })
    await screen.findByText('Mac offline · Last seen 10 min ago')
    expect(screen.getByText('Desk cable clip')).toBeTruthy()
    await forget()
    await screen.findByText('Pair your Mac')
    expect(localStorage.getItem('m3d.chats')).toBeNull()
  })

  it.each([true, false])('offers Check again offline without guessing a sync time (old list %s)', async (saved) => {
    if (saved) localStorage.setItem('m3d.chats', JSON.stringify({ pairing: computer.id, chats: [listedChat('tray', 'Tray')] }))
    answer({ paired_computer: computer })
    computerAnswers(() => new Response('Unreachable', { status: 502 }))
    render(<MobileApp />)
    await linkIs({ kind: 'offline', detail: 'Disconnected' })
    expect(screen.getByText('Mac offline')).toBeTruthy()
    expect(screen.getByText('Wake your Mac and open Materialize 3D. You can still write replies here.')).toBeTruthy()
    expect(screen.queryByText(/Last seen|Synced|Your first design|Loading designs/)).toBeNull()
    expect(!!screen.queryByText('Tray')).toBe(saved)
    computerAnswers(chats)
    fireEvent.click(screen.getByRole('button', { name: /^Check/ }))
    await screen.findByText('Desk cable clip')
  })

  it('shows the Mac link and last sync without an address, and checks again only offline', async () => {
    const now = new Date(2026, 6, 8, 12)
    vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(now)
    answer({ paired_computer: computer })
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    fireEvent.click(button('Settings'))
    expect(button('Paired Mac').textContent).toContain(computer.name + ' · Connected')
    fireEvent.click(button('Paired Mac'))
    expect(screen.getByText(/Last heard from/).textContent).toContain(now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))
    expect(screen.queryByText('Check connection')).toBeNull()
    expect(document.body.textContent).not.toContain(new URL(computer.origin).hostname)
    await linkIs({ kind: 'offline', detail: computer.origin })
    expect(screen.getByText('Offline')).toBeTruthy()
    const later = new Date(2026, 6, 8, 14)
    vi.setSystemTime(later)
    fireEvent.click(button('Check connection'))
    await waitFor(() => expect(screen.getByText(/Last heard from/).textContent).toContain(later.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })))
    fireEvent.click(button('Get pairing help'))
    expect(screen.getByText('Can’t see a code?')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.activeElement).toBe(button('Get pairing help'))
  })

  it('says what Check connection found while the link stays down', async () => {
    let up = false
    answer({ paired_computer: computer })
    computerAnswers(() => (up ? chats() : new Response('The computer did not answer.', { status: 502 })))
    render(<MobileApp />)
    await linkIs({ kind: 'offline', detail: 'The computer did not answer.' })
    fireEvent.click(button('Settings'))
    fireEvent.click(button('Paired Mac'))
    expect(screen.queryByText(/did not answer|refused|answered/)).toBeNull()
    fireEvent.click(button('Check connection'))
    expect(await screen.findByText('Your Mac did not answer. Open Materialize 3D on it, and check that Tailscale is on.')).toBeTruthy()
    up = true
    fireEvent.click(button('Check connection'))
    expect(await screen.findByText('Your Mac answered. This device is connecting again.')).toBeTruthy()
    expect(screen.queryByText(/did not answer/)).toBeNull()
    computerAnswers(() => Response.json({ error: 'This device is not paired.' }, { status: 401 }))
    fireEvent.click(button('Check connection'))
    expect((await screen.findByRole('alert')).textContent).toContain('This device is not paired.')
    await linkIs({ kind: 'connected' })
    expect(screen.queryByText(/did not answer|answered/)).toBeNull()
  })

  it('says nothing about the Mac answering when it goes away again before a new check', async () => {
    let up = false
    answer({ paired_computer: computer })
    computerAnswers(() => (up ? chats() : new Response('The computer did not answer.', { status: 502 })))
    render(<MobileApp />)
    await linkIs({ kind: 'offline', detail: 'The computer did not answer.' })
    fireEvent.click(button('Settings'))
    fireEvent.click(button('Paired Mac'))
    fireEvent.click(button('Check connection'))
    await screen.findByText(/^Your Mac did not answer/)
    up = true
    await linkIs({ kind: 'connected' })
    await screen.findByText(/Last heard from/)
    await linkIs({ kind: 'offline', detail: 'The computer did not answer.' })
    expect(button('Check connection')).toBeTruthy()
    expect(screen.queryByText(/^Your Mac (did not answer|answered)/)).toBeNull()
    up = false
    fireEvent.click(button('Check connection'))
    await screen.findByText(/^Your Mac did not answer/)
    // The link comes and goes before React draws either, and the read it starts gets an answer.
    up = true
    await act(async () => {
      stream.heard?.({ kind: 'connected' })
      stream.heard?.({ kind: 'offline', detail: 'The computer did not answer.' })
    })
    expect(button('Check connection')).toBeTruthy()
    expect(screen.queryByText(/^Your Mac (did not answer|answered)/)).toBeNull()
  })

  it('stays on the Forget page until Forget has ended', async () => {
    let refuse = (_: unknown) => {}
    answer({ paired_computer: computer, forget: new Promise((_, reject) => { refuse = reject }) })
    computerAnswers(chats)
    render(<MobileApp />)
    await forget()
    expect(await screen.findByRole('button', { name: 'Forgetting…' })).toBeTruthy()
    fireEvent.click(button('Back'))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('heading', { name: 'Forget this Mac?' })).toBeTruthy()
    refuse('The Keychain is locked.')
    expect((await screen.findByRole('alert')).textContent).toContain('The Keychain is locked.')
    fireEvent.click(button('Back'))
    expect(screen.queryByRole('heading', { name: 'Forget this Mac?' })).toBeNull()
  })

  it('explains Forget, keeps a draft on cancel or failure and retries only on confirmation', async () => {
    answerWithDrafts({ paired_computer: computer })
    kept.set('desk-clip', { text: 'Keep this', pictures: [], sent: null })
    render(<MobileApp />)
    await confirmForget()
    expect(screen.getByRole('heading', { name: 'Forget this Mac?' })).toBeTruthy()
    expect(screen.getByText(/unsent messages/).textContent).toMatch(/Mac keeps its chats.*Settings.*Phone and tablet/)
    fireEvent.click(button('Keep pairing'))
    expect(document.activeElement).toBe(button('Forget this Mac'))
    expect(kept.get('desk-clip')?.text).toBe('Keep this')
    expect(invoke).not.toHaveBeenCalledWith('forget')
    fireEvent.click(button('Forget this Mac'))
    device.forgetFails = 'The Keychain is locked.'
    fireEvent.click(button('Forget this Mac'))
    expect((await screen.findByRole('alert')).textContent).toContain('The Keychain is locked.')
    expect(kept.get('desk-clip')?.text).toBe('Keep this')
    device.forgetFails = null
    fireEvent.click(button('Forget this Mac'))
    await screen.findByText('Pair your Mac')
    expect(kept.size).toBe(0)
  })

  it('shows the app version, help for current capabilities and the privacy policy when usage sharing is unavailable', async () => {
    answer({ paired_computer: computer })
    render(<MobileApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    expect(button('About Materialize 3D').textContent).toContain('Version ' + version)
    fireEvent.click(button('About Materialize 3D'))
    expect(screen.getByText('Version ' + version)).toBeTruthy()
    fireEvent.click(button('Help'))
    expect(screen.getByText(/Open a design and write/)).toBeTruthy()
    expect(screen.getByText(/Open the print file on your Mac/)).toBeTruthy()
    expect(screen.getByText(/Not yet/)).toBeTruthy()
    expect(screen.getByText(/write a reply/)).toBeTruthy()
    expect(screen.getByText('Describe what you need. Your Mac builds the model and prepares a print file.')).toBeTruthy()
    fireEvent.click(button('Privacy'))
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.getByText(/Tailscale/).textContent).toContain('Your Mac sends them to the AI you chose')
    fireEvent.click(button('Read privacy policy'))
    expect(screen.getByRole('article').textContent).toContain('Like any internet service')
    fireEvent.click(button('Back'))
    expect(document.activeElement).toBe(button('Read privacy policy'))
    fireEvent.click(button('Back'))
    expect(document.activeElement).toBe(button('Privacy'))
    fireEvent.click(button('Back'))
    expect(document.activeElement).toBe(button('Help'))
  })

  it('offers pairing help and privacy before pairing, without a usage question or switch', async () => {
    answer({ paired_computer: null })
    render(<MobileApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'Help and privacy' }))
    fireEvent.click(button('Get pairing help'))
    expect(screen.getByText('Can’t see a code?')).toBeTruthy()
    fireEvent.click(button('Back'))
    fireEvent.click(button('Privacy'))
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.getByText(/Tailscale/)).toBeTruthy()
    fireEvent.click(button('Read privacy policy'))
    expect(screen.getByRole('article').textContent).toContain('Like any internet service')
    fireEvent.click(button('Back'))
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(button('Back'))
    expect(document.activeElement).toBe(button('Help and privacy'))
  })

  it('turns dark from Settings and keeps the choice', async () => {
    answer({ paired_computer: computer })
    computerAnswers(chats)
    render(<MobileApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    fireEvent.click(button('Appearance'))
    const dark = screen.getByRole('radio', { name: 'Dark' })
    expect(screen.getByRole('radio', { name: 'Light', checked: true })).toBeTruthy()
    expect(document.documentElement.dataset.theme).toBe('light')
    fireEvent.click(dark)
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(localStorage.getItem('materialize-3d.theme')).toBe('dark')
    fireEvent.click(screen.getByRole('radio', { name: 'Light' }))
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('keeps the refreshed list when an earlier, slower read answers last', async () => {
    answer({ paired_computer: computer })
    let first: (response: Response) => void = () => {}
    let reads = 0
    vi.stubGlobal('fetch', (url: string) => {
      if (!url.endsWith('/api/v1/chats')) return Promise.resolve(new Response('Not found', { status: 404 }))
      reads += 1
      if (reads === 1) return new Promise<Response>((resolve) => (first = resolve))
      return Promise.resolve(Response.json([listedChat('hook', 'Wall hook')]))
    })
    render(<MobileApp />)
    fireEvent.click(await screen.findByRole('button', { name: /^Refresh/ }))
    expect(await screen.findByRole('button', { name: 'Wall hook' })).toBeTruthy()

    const readMs = JSON.parse(localStorage.getItem('m3d.chats')!).readMs
    expect(readMs).toEqual(expect.any(Number))
    vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(readMs + 60_000)
    first(Response.json([listedChat('desk-clip', 'Desk cable clip')]))
    await new Promise((settle) => setTimeout(settle, 50))
    expect(screen.getByRole('button', { name: 'Wall hook' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Desk cable clip' })).toBeNull()
    expect(JSON.parse(localStorage.getItem('m3d.chats')!).readMs).toBe(readMs)
  })

  it('opens the photo chooser from a real button, which gives way to Cancel during pairing', async () => {
    answer({ paired_computer: null })
    const opened = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    render(<MobileApp />)

    await startPairing()
    const button = await screen.findByRole('button', { name: 'Choose code from Photos' })
    button.focus()
    expect(document.activeElement).toBe(button)
    fireEvent.click(button)
    expect(opened).toHaveBeenCalledTimes(1)
    opened.mockRestore()

    invoke.mockImplementation(async (command: string) => (command === 'pair' ? new Promise(() => {}) : null))
    qrText.value = link
    choosePicture()
    await screen.findByText('Connecting to your Mac')
    expect(screen.queryByRole('button', { name: 'Choose code from Photos' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
  })

  describe('role picks', () => {
    /** Opens the chat with the link to the computer up, once the pickers have the models. */
    async function openBracket(commands: Record<string, unknown> = {}) {
      answerWithDrafts({ paired_computer: computer, ...commands })
      render(<MobileApp />)
      await linkIs({ kind: 'connected' })
      fireEvent.click(await screen.findByRole('button', { name: 'Shelf bracket' }))
      await screen.findByText('No model in this chat yet.')
      expect(shownPair().lead).toBe('GPT 6.1 Sol')
    }

    const pickLead = (name: string) => pickRole('lead', name)

    // A send can find a model retired while the chat on the phone says nothing of it, so choosing it again is what clears it.
    it.each(['lead', 'helper'] as const)('saves the same %s when the person chooses it again', async (role) => {
      const { saves } = computerWithRoles()
      await openBracket()

      pickRole(role, role === 'lead' ? 'GPT 6.1 Sol' : 'Astra')

      await waitFor(() => expect(saves).toEqual([{ [role]: role === 'lead' ? SOL : ASTRA }]))
    })

    it('saves a picked lead through the computer, and a chat opened again shows it', async () => {
      const { saves } = computerWithRoles()
      await openBracket({ forget: null })

      pickLead('Astra')
      await waitFor(() => expect(shownPair().lead).toBe('Astra'))
      fireEvent.click(screen.getByRole('button', { name: 'Designs' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Shelf bracket' }))

      expect(shownPair().lead).toBe('Astra')
      expect(saves).toEqual([{ lead: ASTRA }])
    })

    it('shows a pair the desktop changed, from the computer’s stream, in the open chat', async () => {
      const { desktopSets } = computerWithRoles()
      await openBracket()

      desktopSets({ lead: ASTRA, helper: null })
      const desktop = { id: 'bracket', title: 'Shelf bracket', conversation: 1, createdMs: 0, model: ASTRA, helper: null }
      await linkIs({ kind: 'event', event: { type: 'project', project: desktop } })

      await waitFor(() => expect(shownPair().lead).toBe('Astra'))
      expect(shownPair().helper).toBe('None')
    })

    it('holds Send after a pick that the computer took until a list read shows the pair, as when the desktop changed it meanwhile', async () => {
      const failLists = { next: 0 }
      const { answerNext, desktopSets } = computerWithRoles(['/chats/bracket/roles'], () => false, failLists)
      await openBracket()
      fireEvent.change(screen.getByLabelText('Ask for a change'), { target: { value: 'Make it thicker' } })
      const send = () => screen.getByRole('button', { name: 'Send reply' }) as HTMLButtonElement
      await waitFor(() => expect(send().disabled).toBe(false))

      pickLead('Astra')
      // The desktop clears the helper while the pick is out, so this device does not apply its event.
      desktopSets({ helper: null })
      const desktop = { id: 'bracket', title: 'Shelf bracket', conversation: 1, createdMs: 0, model: SOL, helper: null }
      await linkIs({ kind: 'event', event: { type: 'project', project: desktop } })
      failLists.next = 1
      answerNext()

      expect((await screen.findByRole('alert')).textContent).toContain('The chat list could not be read.')
      expect(send().disabled).toBe(true)
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      await waitFor(() => expect(shownPair().helper).toBe('None'))
      expect(send().disabled).toBe(false)
    })

    it('keeps a confirmed pair and holds Send when a late event from an older save arrives and the reread fails', async () => {
      const failLists = { next: 0 }
      computerWithRoles([], () => false, failLists)
      await openBracket()
      fireEvent.change(screen.getByLabelText('Ask for a change'), { target: { value: 'Make it thicker' } })
      const send = () => screen.getByRole('button', { name: 'Send reply' }) as HTMLButtonElement

      // The phone saves Astra, and the list read after it confirms Astra.
      pickLead('Astra')
      await waitFor(() => expect(send().disabled).toBe(false))
      expect(shownPair().lead).toBe('Astra')

      // Then the stream delivers an event from before that save, naming the old lead, and the reread fails.
      failLists.next = 1
      const older = { id: 'bracket', title: 'Shelf bracket', conversation: 1, createdMs: 0, model: SOL, helper: ASTRA }
      await linkIs({ kind: 'event', event: { type: 'project', project: older } })
      expect((await screen.findByRole('alert')).textContent).toContain('The chat list could not be read.')
      expect(shownPair().lead).toBe('Astra')
      expect(send().disabled).toBe(true)

      // The next event's reread works: it shows the pair the computer holds, lets Send go, and takes the error away.
      await linkIs({ kind: 'event', event: { type: 'project', project: older } })
      await waitFor(() => expect(send().disabled).toBe(false))
      expect(shownPair().lead).toBe('Astra')
      expect(screen.queryByRole('alert')).toBeNull()
    }, 10_000)

    it('keeps Send off through a reconnect until the list read it brings, never on in between', async () => {
      computerWithRoles()
      await openBracket()
      fireEvent.change(screen.getByLabelText('Ask for a change'), { target: { value: 'Make it thicker' } })
      const send = () => screen.getByRole('button', { name: 'Send reply' }) as HTMLButtonElement
      await waitFor(() => expect(send().disabled).toBe(false))
      await linkIs({ kind: 'offline', detail: 'The computer did not answer.' })
      expect(send().disabled).toBe(true)

      // Every change the screen makes to Send on the way back: one only, when the list read lets it go.
      const changes: MutationRecord[] = []
      const watch = new MutationObserver((records) => changes.push(...records))
      watch.observe(send(), { attributes: true, attributeFilter: ['disabled'] })
      // The reconnect reads the list once, so a second read cannot drop the first one's answer.
      const reads: string[] = []
      const answer = globalThis.fetch
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
        if (url.endsWith('/api/v1/chats')) reads.push(url)
        return answer(url, init)
      })
      await linkIs({ kind: 'connected' })
      await waitFor(() => expect(send().disabled).toBe(false))
      changes.push(...watch.takeRecords())
      watch.disconnect()
      expect(changes).toHaveLength(1)
      expect(reads).toHaveLength(1)
    })

    it('sends nothing for a tap that lands after a drop and reconnect, before the screen redraws or the list is read', async () => {
      const { log } = computerWithRoles()
      await openBracket()
      fireEvent.change(screen.getByLabelText('Ask for a change'), { target: { value: 'Make it thicker' } })
      const send = () => screen.getByRole('button', { name: 'Send reply' }) as HTMLButtonElement
      await waitFor(() => expect(send().disabled).toBe(false))

      const sent = () => log.filter((write) => write.startsWith('PUT /chats/bracket/draft') || write.startsWith('POST /chats/bracket/send'))

      // The link drops and comes back in one batch, outside act, as the native channel delivers it, and the tap lands
      // on the Send the screen still draws as on.
      stream.heard?.({ kind: 'offline', detail: 'The computer did not answer.' })
      stream.heard?.({ kind: 'connected' })
      expect(send().disabled).toBe(false)
      fireEvent.click(send())
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
      expect(sent()).toEqual([])

      // Once the reconnect's list read lands, a new tap sends.
      await waitFor(() => expect(send().disabled).toBe(false))
      fireEvent.click(send())
      await waitFor(() => expect(sent()).toEqual(['PUT /chats/bracket/draft', 'POST /chats/bracket/send']))
    })

    it('sends nothing for a tap that lands after the link drops, before the screen redraws', async () => {
      const { log } = computerWithRoles()
      await openBracket()
      fireEvent.change(screen.getByLabelText('Ask for a change'), { target: { value: 'Make it thicker' } })
      const send = () => screen.getByRole('button', { name: 'Send reply' }) as HTMLButtonElement
      await waitFor(() => expect(send().disabled).toBe(false))

      stream.heard?.({ kind: 'offline', detail: 'The computer did not answer.' })
      expect(send().disabled).toBe(false)
      fireEvent.click(send())
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
      expect(log.filter((write) => write.startsWith('PUT /chats/bracket/draft') || write.startsWith('POST /chats/bracket/send'))).toEqual([])
    })

    it('reads nothing on opening a chat, so no extra read drops a reconnect’s', async () => {
      computerWithRoles()
      await openBracket()
      fireEvent.click(screen.getByRole('button', { name: 'Designs' }))
      await screen.findByRole('button', { name: 'Shelf bracket' })
      const reads: string[] = []
      const answer = globalThis.fetch
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
        if (url.endsWith('/api/v1/chats')) reads.push(url)
        return answer(url, init)
      })
      fireEvent.click(screen.getByRole('button', { name: 'Shelf bracket' }))
      await screen.findByLabelText('Design menu')
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
      expect(reads).toEqual([])
    })

    it('reads the open chat again after a drop and reconnect that reach the screen together', async () => {
      computerWithRoles()
      await openBracket()
      const reads: string[] = []
      const answer = globalThis.fetch
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
        if (url.endsWith('/api/v1/chats/bracket')) reads.push(url)
        return answer(url, init)
      })
      await act(async () => {
        stream.heard?.({ kind: 'offline', detail: 'The computer did not answer.' })
        stream.heard?.({ kind: 'connected' })
      })
      await waitFor(() => expect(reads).toHaveLength(1))
    })

    it('keeps a reconnect read that worked when a later read from going back to the list fails', async () => {
      const held: string[] = []
      const failLists = { next: 0 }
      const { answerNext } = computerWithRoles(held, () => false, failLists)
      await openBracket()
      fireEvent.change(screen.getByLabelText('Ask for a change'), { target: { value: 'Make it thicker' } })
      const send = () => screen.getByRole('button', { name: 'Send reply' }) as HTMLButtonElement
      await waitFor(() => expect(send().disabled).toBe(false))

      // The link drops and comes back with the chat open, and its list read waits. The person goes back to the list,
      // which reads again. The reconnect's read answers, then the later one fails.
      held.push('/chats')
      await linkIs({ kind: 'offline', detail: 'The computer did not answer.' })
      await linkIs({ kind: 'connected' })
      fireEvent.click(screen.getByRole('button', { name: 'Designs' }))
      await act(async () => answerNext())
      held.length = 0
      failLists.next = 1
      await act(async () => answerNext())
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)))

      fireEvent.click(await screen.findByRole('button', { name: 'Shelf bracket' }))
      await waitFor(() => expect(send().disabled).toBe(false))
    })

    it('reads the list on Refresh after a list read dropped the chat that was open', async () => {
      computerWithRoles()
      await openBracket()
      const reads: string[] = []
      const answer = globalThis.fetch
      let gone = false
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
        if (url.endsWith('/api/v1/chats')) {
          reads.push(url)
          if (gone) return Promise.resolve(Response.json([]))
        }
        return answer(url, init)
      })
      // The computer no longer lists the open chat, so the next list read takes it away and the list shows.
      gone = true
      await linkIs({ kind: 'event', event: { type: 'project', project: { id: 'bracket' } } })
      const refresh = await screen.findByRole('button', { name: /^Refresh/ })
      reads.length = 0
      fireEvent.click(refresh)
      await waitFor(() => expect(reads).toHaveLength(1))
    })

    it('turns Send off within the event itself, so a tap queued right behind it sends nothing', async () => {
      computerWithRoles()
      await openBracket()
      fireEvent.change(screen.getByLabelText('Ask for a change'), { target: { value: 'Make it thicker' } })
      const send = () => screen.getByRole('button', { name: 'Send reply' }) as HTMLButtonElement
      await waitFor(() => expect(send().disabled).toBe(false))

      // Delivered outside act, as the native channel does, with nothing rendered in between.
      const desktop = { id: 'bracket', title: 'Shelf bracket', conversation: 1, createdMs: 0, model: ASTRA, helper: null }
      stream.heard?.({ kind: 'event', event: { type: 'project', project: desktop } })
      expect(send().disabled).toBe(true)
      await waitFor(() => expect(send().disabled).toBe(false))
    })

    it('lets Send go after a refused pick once the read after it shows the pair the computer kept', async () => {
      computerWithRoles([], (change) => 'lead' in change)
      await openBracket()
      fireEvent.change(screen.getByLabelText('Ask for a change'), { target: { value: 'Make it thicker' } })
      const send = () => screen.getByRole('button', { name: 'Send reply' }) as HTMLButtonElement
      await waitFor(() => expect(send().disabled).toBe(false))

      pickLead('Astra')
      expect(await screen.findByRole('alert')).toBeTruthy()
      await waitFor(() => expect(shownPair().lead).toBe('GPT 6.1 Sol'))
      await waitFor(() => expect(send().disabled).toBe(false))
    })

    it('checks the saved pair again from the chat when the first check fails, and keeps the reply', async () => {
      const failLists = { next: 0 }
      computerWithRoles([], (change) => 'lead' in change, failLists)
      await openBracket()
      fireEvent.change(screen.getByRole('textbox', { name: 'Ask for a change' }), { target: { value: 'Make it thicker' } })

      failLists.next = 1
      pickLead('Astra')
      expect((await screen.findByRole('alert')).textContent).toContain('The chat list could not be read.')
      expect(screen.getByRole('button', { name: 'Send reply' }).hasAttribute('disabled')).toBe(true)

      fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' }))
      await waitFor(() => expect(screen.getByRole('button', { name: 'Send reply' }).hasAttribute('disabled')).toBe(false))
      expect(shownPair().lead).toBe('GPT 6.1 Sol')
      expect((screen.getByRole('textbox', { name: 'Ask for a change' }) as HTMLTextAreaElement).value).toBe('Make it thicker')
    })

    it('sends a pick made after Send with the next message, not the one already sent', async () => {
      const { log, answerNext } = computerWithRoles(['/chats/bracket/draft'])
      await openBracket({ forget: null })

      fireEvent.change(screen.getByRole('textbox', { name: 'Ask for a change' }), { target: { value: 'Make it thicker' } })
      fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
      await waitFor(() => expect(log).toEqual(['PUT /chats/bracket/draft']))
      pickLead('Astra')
      answerNext()

      await waitFor(() => expect(log).toEqual(['PUT /chats/bracket/draft', 'POST /chats/bracket/send', 'PUT /chats/bracket/roles']))
    })
  })
})

/** Holds the next draft write until the returned function lets it go. */
function holdSave(): () => void {
  let release = () => {}
  device.saveWaits = new Promise<void>((resolve) => (release = resolve))
  return () => release()
}

/** Holds the next Forget until the returned function lets it go. */
function holdForget(): () => void {
  let release = () => {}
  device.forgetWaits = new Promise<void>((resolve) => (release = resolve))
  return () => release()
}

/** The computer as the window reaches it through `m3dremote://`. `reach` false answers 502, as Rust does when it cannot reach the computer. */
const computerSide = {
  reach: true,
  requests: [] as string[],
  /** The revision the computer's last draft save got. Each save gets the next one. */
  rev: 40,
  /** The revision of each send that reached the computer, in order. */
  sent: [] as number[],
  /** How the computer meets the next send: whether it commits it, and what the device hears back. */
  nextSend: null as { commits: boolean; answer: () => Response } | null,
  /** What the device hears when it settles a send, in place of the computer's answer. */
  settleAnswer: null as (() => Response) | null,
  accepted: new Set<number>(),
  /** The revisions a settle took away, which the computer then refuses to send. */
  retired: new Set<number>(),
  list: [listedChat('desk-clip', 'Desk cable clip')],
  chat: { project: 'desk-clip', entries: [] as unknown[], running: false, waiting: null, turn: null as unknown, seq: 1 },
  files: [] as unknown[],
  /** Requests, as `METHOD /path`, the computer answers only once the test lets them go. */
  waits: new Map<string, Promise<void>>(),
}
const CHAT = 'm3dremote://localhost/api/v1/chats/desk-clip'
const view = { project: 'desk-clip', entries: [], running: false, waiting: null, turn: null, seq: 1 }

/** Holds the next `request` until the returned function lets it go. */
function hold(request: string): () => void {
  let release = () => {}
  computerSide.waits.set(request, new Promise<void>((resolve) => (release = resolve)))
  return () => release()
}

/** The answer the device gets when the link drops mid-request. */
const lost = () => {
  computerSide.reach = false
  return new Response('The computer did not answer. connection closed', { status: 502 })
}

/** A chat as the phone service lists it, with the pair its next message runs with. */
const asListed = (chat: { id: string; title: string }) => ({
  createdMs: 0,
  lead: { provider: 'anthropic', modelId: 'claude-opus-5-5' },
  helper: null,
  status: { running: false, printed: false, printFiles: 0, parts: 0, lastMs: 0 },
  ...chat,
})

const routeComputer = async (url: string, init?: { method?: string; body?: string }) => {
  const method = init?.method ?? 'GET'
  const request = `${method} ${url.replace('m3dremote://localhost/api/v1', '')}`
  computerSide.requests.push(request)
  const waiting = computerSide.waits.get(request)
  computerSide.waits.delete(request)
  await waiting
  if (!computerSide.reach) return new Response('The computer did not answer.', { status: 502 })
  if (url === 'm3dremote://localhost/api/v1/chats') return Response.json(computerSide.list.map(asListed))
  if (url === 'm3dremote://localhost/api/v1/models') return Response.json([])
  if (url === CHAT) return Response.json(computerSide.chat)
  if (url === `${CHAT}/files`) return Response.json(computerSide.files)
  if (url === `${CHAT}/draft` && method === 'PUT') return Response.json({ rev: ++computerSide.rev })
  if (url === `${CHAT}/send` && method === 'POST') {
    const { rev } = JSON.parse(init?.body ?? '{}') as { rev: number }
    computerSide.sent.push(rev)
    if (computerSide.retired.has(rev)) return Response.json({ error: 'The draft changed before it went out. Send it again.' }, { status: 409 })
    const meet = computerSide.nextSend
    computerSide.nextSend = null
    if (meet?.commits !== false) computerSide.accepted.add(rev)
    return meet === null ? Response.json({ project: { id: 'desk-clip' } }) : meet.answer()
  }
  const settling = /\/sends\/(\d+)\/settle$/.exec(url)
  if (settling && method === 'POST') {
    if (computerSide.settleAnswer !== null) return computerSide.settleAnswer()
    const rev = Number(settling[1])
    if (!computerSide.accepted.has(rev)) computerSide.retired.add(rev)
    return Response.json({ accepted: computerSide.accepted.has(rev) })
  }
  return new Response('Not found', { status: 404 })
}

const sendButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Send reply' })
const messageBox = () => screen.getByLabelText<HTMLTextAreaElement>('Ask for a change')
const settles = () => computerSide.requests.filter((r) => r === 'POST /chats/desk-clip/sends/41/settle').length
/** Longer than any wait a send could take before it asks the computer again by itself. */
const quietSpell = () => new Promise((resolve) => setTimeout(resolve, 2_100))
const writes = () => computerSide.requests.filter((r) => r.startsWith('PUT') || r.startsWith('POST'))
const puts = () => writes().filter((r) => r.startsWith('PUT'))
const backToChats = () => fireEvent.click(screen.getByRole('button', { name: 'Designs' }))
/** Forget is in Settings. Designs returns to the list. */
const confirmForget = async () => {
  fireEvent.click(await screen.findByText('Settings', { selector: 'button' }))
  fireEvent.click(screen.getByLabelText('Paired Mac', { selector: 'button' }))
  fireEvent.click(screen.getByText('Forget this Mac', { selector: 'button' }))
  return screen.getByText('Forget this Mac', { selector: 'button' })
}
const forget = async () => fireEvent.click(await confirmForget())
const backFromSettings = () => fireEvent.click(screen.getByRole('button', { name: 'Designs' }))
const reopen = async () => {
  fireEvent.click(await screen.findByText('Desk cable clip'))
  return screen.findByLabelText<HTMLTextAreaElement>('Ask for a change')
}

/**
 * Opens the chat on a paired device, whether or not its message box shows. The chat list from an earlier launch lets it
 * open while the computer is away.
 */
async function tapChat() {
  answerWithDrafts({ paired_computer: computer })
  localStorage.setItem('m3d.chats', JSON.stringify({ pairing: computer.id, chats: computerSide.list.map(asListed) }))
  render(<MobileApp />)
  fireEvent.click(await screen.findByText('Desk cable clip'))
}

async function openChat() {
  await tapChat()
  return screen.findByLabelText<HTMLTextAreaElement>('Ask for a change')
}

/** Opens the chat with this draft kept on the device and the link up, ready to send. */
async function readyToSend(text = 'Make the clip 2 mm thicker') {
  kept.set('desk-clip', { text, pictures: [], sent: null })
  await openChat()
  await linkIs({ kind: 'connected' })
  await waitFor(() => expect(sendButton().disabled).toBe(false))
}

describe('a draft and the link to the computer', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', routeComputer)
  })

  afterEach(() => {
    kept.clear()
    localStorage.clear()
    Object.assign(device, { loadFails: null, saveFails: null, saveWaits: null, forgetFails: null, forgetWaits: null })
    Object.assign(computerSide, {
      reach: true,
      requests: [],
      rev: 40,
      sent: [],
      nextSend: null,
      settleAnswer: null,
      accepted: new Set(),
      retired: new Set(),
      list: [listedChat('desk-clip', 'Desk cable clip')],
      chat: view,
      files: [],
      waits: new Map(),
    })
  })

  it('adds and removes individual photos without changing the words', async () => {
    await readyToSend('Use this shape')
    const add = async (name: string) => {
      fireEvent.change(screen.getByLabelText('Choose photo'), { target: { files: [new File(['jpg'], name, { type: 'image/jpeg' })] } })
      await screen.findByAltText(name)
    }
    expect(screen.getByRole('button', { name: 'Add photo' })).toBeTruthy()
    await add('front.jpg')
    expect(screen.getByText('1 photo attached')).toBeTruthy()
    expect(screen.getByText('Your photo goes to your Mac when you send the reply.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add another' })).toBeTruthy()
    await add('side.jpg')
    expect(screen.getByText('2 photos attached')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove photo' })[0])
    expect(screen.queryByAltText('front.jpg')).toBeNull()
    expect(screen.getByAltText('side.jpg')).toBeTruthy()
    expect(messageBox().value).toBe('Use this shape')
    await waitFor(() => expect(kept.get('desk-clip')?.pictures.map((photo) => photo.name)).toEqual(['side.jpg']))
    expect(writes()).toEqual([])
  })

  it.each([true, false])('shows exactly one new copy of repeated words, event first %s', async (eventFirst) => {
    const previous = { id: 1, kind: 'user', text: 'Once more', images: [], files: [] }
    computerSide.chat = { ...view, entries: [previous] }
    await readyToSend(previous.text)
    const send = hold('POST /chats/desk-clip/send')
    const messages = within(screen.getByTestId('messages'))
    expect(messages.getAllByText(previous.text)).toHaveLength(1)
    fireEvent.click(sendButton())
    expect(messageBox().value).toBe('')
    expect(messages.getAllByText(previous.text)).toHaveLength(2)
    expect(messages.getByText('Sending to your Mac')).toBeTruthy()
    await waitFor(() => expect(writes()).toContain('POST /chats/desk-clip/send'))
    const event = () => linkIs({ kind: 'event', event: { type: 'chat', ...view, seq: 3, entries: [{ ...previous, id: 3 }] } })
    if (eventFirst) {
      await event()
      expect(messages.queryByText('Sending to your Mac')).toBeNull()
      expect(messages.getAllByText(previous.text)).toHaveLength(2)
    }
    send()
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
    expect(messages.getAllByText(previous.text)).toHaveLength(2)
    if (!eventFirst) {
      expect(messages.getByText('Sending to your Mac')).toBeTruthy()
      await event()
    }
    await event()
    expect(messages.queryByText('Sending to your Mac')).toBeNull()
    expect(messages.getAllByText(previous.text)).toHaveLength(2)
    expect(computerSide.sent).toEqual([41])
  })

  it('keeps an unconfirmed reply in the chat after a relaunch, though an older one has the same words', async () => {
    const previous = { id: 1, kind: 'user', text: 'Once more', images: [], files: [] }
    computerSide.chat = { ...view, entries: [previous] }
    computerSide.settleAnswer = () => new Response('Upstream failed', { status: 500 })
    kept.set('desk-clip', { text: 'Once more', pictures: [], sent: { rev: 41 } })
    answerWithDrafts({ paired_computer: computer })
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    fireEvent.click(await screen.findByRole('button', { name: 'Desk cable clip' }))
    await screen.findByText('Did your reply arrive?')
    const messages = within(screen.getByTestId('messages'))
    await waitFor(() => expect(messages.getAllByText('Once more')).toHaveLength(2))

    // The Mac says it has the message, and its own copy then stands in the chat once.
    computerSide.settleAnswer = null
    computerSide.accepted.add(41)
    computerSide.chat = { ...view, seq: 5, entries: [previous, { ...previous, id: 3 }] }
    fireEvent.click(screen.getByRole('button', { name: 'Check delivery' }))
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
    await waitFor(() => expect(messages.getAllByText('Once more')).toHaveLength(2))
    expect(messages.queryByText('Sending to your Mac')).toBeNull()
  })

  it('shows a reply sent before a relaunch once, when the Mac’s copy is in the chat and delivery is unchecked', async () => {
    const previous = { id: 1, kind: 'user', text: 'Once more', images: [], files: [] }
    computerSide.chat = { ...view, entries: [previous] }
    computerSide.settleAnswer = () => new Response('Upstream failed', { status: 500 })
    computerSide.nextSend = { commits: true, answer: () => new Response('Upstream failed', { status: 500 }) }
    await readyToSend(previous.text)
    fireEvent.click(sendButton())
    await screen.findByText('Did your reply arrive?')

    cleanup()
    // An unchecked reply takes the message box's place, so the row is opened without waiting for the box.
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    fireEvent.click(await screen.findByRole('button', { name: 'Desk cable clip' }))
    await screen.findByText('Did your reply arrive?')
    const copies = () => within(screen.getByTestId('messages')).getAllByText(previous.text)
    // The older message with the same words must not stand in for this one.
    await waitFor(() => expect(copies()).toHaveLength(2))
    await linkIs({ kind: 'event', event: { type: 'chat', ...view, seq: 3, entries: [{ ...previous, id: 3 }] } })
    expect(screen.getByText('Did your reply arrive?')).toBeTruthy()
    expect(copies()).toHaveLength(2)

    computerSide.settleAnswer = null
    computerSide.chat = { ...view, seq: 3, entries: [previous, { ...previous, id: 3 }] }
    fireEvent.click(screen.getByRole('button', { name: 'Check delivery' }))
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
    expect(copies()).toHaveLength(2)
  })

  it('keeps a reply sent before the chat was read, though an older one has the same words', async () => {
    const previous = { id: 1, kind: 'user', text: 'Once more', images: [], files: [] }
    computerSide.chat = { ...view, entries: [previous] }
    kept.set('desk-clip', { text: 'Once more', pictures: [], sent: null })
    const read = hold('GET /chats/desk-clip')
    const send = hold('POST /chats/desk-clip/send')
    await openChat()
    await linkIs({ kind: 'connected' })
    await waitFor(() => expect(sendButton().disabled).toBe(false))
    fireEvent.click(sendButton())
    read()
    const messages = within(screen.getByTestId('messages'))
    await waitFor(() => expect(messages.getAllByText('Once more')).toHaveLength(2))
    expect(messages.getByText('Sending to your Mac')).toBeTruthy()
    computerSide.chat = { ...view, seq: 5, entries: [previous, { ...previous, id: 3 }] }
    send()
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
    await waitFor(() => expect(messages.queryByText('Sending to your Mac')).toBeNull())
    await waitFor(() => expect(messages.getAllByText('Once more')).toHaveLength(2))
    expect(computerSide.sent).toEqual([41])
  })

  it.each([
    ['a sign-in', { kind: 'login', provider: 'anthropic', name: 'Anthropic', fix: 'Sign in to Anthropic.' }],
    ['another AI', { kind: 'error', detail: 'Astra was retired.', fix: 'Try again', retired: { role: 'lead', model: ASTRA, replacement: SOL } }],
  ])('offers no print file while the Mac waits for %s', async (_, waiting) => {
    computerSide.files = [{ rel: 'clip.stl', size: 1000, modifiedMs: 1 }]
    computerSide.list[0].status.parts = 1
    await openChat()
    await linkIs({ kind: 'connected' })
    expect(await screen.findByText('Happy with it?')).toBeTruthy()
    await linkIs({ kind: 'event', event: { type: 'chat', ...view, seq: 2, waiting } })
    expect(screen.queryByText('Happy with it?')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Make the print file' })).toBeNull()
  })

  it('keeps the earlier reply marked as sending when only the latest lacks confirmation', async () => {
    await readyToSend('First reply')
    fireEvent.click(sendButton())
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
    fireEvent.change(messageBox(), { target: { value: 'Second reply' } })
    computerSide.nextSend = { commits: true, answer: lost }
    fireEvent.click(sendButton())
    await screen.findByText('Did your reply arrive?')
    expect(screen.getByText('First reply')).toBeTruthy()
    expect(screen.getByText('Second reply')).toBeTruthy()
    expect(screen.getAllByText('Sending to your Mac')).toHaveLength(1)
    await linkIs({ kind: 'offline', detail: 'The link dropped.' })
    computerSide.reach = true
    await linkIs({ kind: 'connected' })
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
  })

  it('replaces a photo-only reply when the Mac lists the renamed file for this revision', async () => {
    await openChat()
    await linkIs({ kind: 'connected' })
    fireEvent.change(screen.getByLabelText('Choose photo'), { target: { files: [new File(['jpg'], 'photo.jpg')] } })
    await screen.findByAltText('photo.jpg')
    fireEvent.click(sendButton())
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
    expect(screen.getByText('photo.jpg')).toBeTruthy()
    const entry = { id: 5, kind: 'user', text: '', images: [], files: ['refs/draft-41/front.jpg'] }
    await linkIs({ kind: 'event', event: { type: 'chat', ...view, seq: 3, entries: [entry] } })
    expect(screen.queryByText('photo.jpg')).toBeNull()
    expect(screen.getByText('front.jpg')).toBeTruthy()
    expect(screen.queryByText('Sending to your Mac')).toBeNull()
  })

  it('sends one print request through the outbox, only with a model, an empty reply and an idle Mac', async () => {
    const part = { rel: 'clip.stl', size: 1000, modifiedMs: 1 }
    computerSide.files = [part]
    computerSide.list[0].status.parts = 1
    const box = await openChat()
    const action = () => screen.queryByRole('button', { name: 'Make the print file' })
    expect(action()).toBeNull()
    await linkIs({ kind: 'connected' })
    await screen.findByText('Happy with it?')
    fireEvent.change(box, { target: { value: ' ' } })
    expect(action()).toBeNull()
    fireEvent.change(box, { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('Choose photo'), { target: { files: [new File(['jpg'], 'part.jpg')] } })
    expect(action()).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove photo' }))
    await linkIs({ kind: 'event', event: { type: 'chat', ...view, running: true, seq: 2 } })
    expect(action()).toBeNull()
    await linkIs({ kind: 'event', event: { type: 'chat', ...view, running: false, seq: 3 } })
    const print = await screen.findByRole('button', { name: 'Make the print file' })
    const finish = hold('POST /chats/desk-clip/send')
    act(() => { print.click(); print.click() })
    expect(screen.getByText('Make the print file.')).toBeTruthy()
    await waitFor(() => expect(kept.get('desk-clip')).toEqual({ text: 'Make the print file.', pictures: [], sent: { rev: 41, after: -1 } }))
    expect(action()).toBeNull()
    finish()
    await waitFor(() => expect(computerSide.sent).toEqual([41]))
    expect(action()).toBeNull()
    expect(writes()).toEqual(['PUT /chats/desk-clip/draft', 'POST /chats/desk-clip/send'])
  })

  it.each([
    ['holds the print file', [{ rel: 'done.3mf', size: 2000, modifiedMs: 2 }], false],
    ['still has none', [], true],
  ])('offers no print file after a turn until the list read after it, which %s', async (_, made, offered) => {
    const part = { rel: 'clip.stl', size: 1000, modifiedMs: 1 }
    computerSide.files = [part]
    computerSide.list[0].status.parts = 1
    await openChat()
    await linkIs({ kind: 'connected' })
    const action = () => screen.queryByRole('button', { name: 'Make the print file' })
    await waitFor(() => expect(action()).not.toBeNull())
    const asked = { id: 2, kind: 'user', text: 'Finish it.', images: [], files: [] }
    await linkIs({ kind: 'event', event: { type: 'chat', ...view, seq: 2, running: true, entries: [asked] } })
    const read = hold('GET /chats/desk-clip/files')
    computerSide.files = [part, ...made]
    const answer = { id: 3, kind: 'assistant', text: 'Done.', calls: [], model: SOL }
    await linkIs({ kind: 'event', event: { type: 'chat', ...view, seq: 3, entries: [answer] } })
    expect(screen.getByText('Done.')).toBeTruthy()
    // The phone still holds the list from before the turn.
    expect(action()).toBeNull()
    await act(async () => read())
    await waitFor(() => expect(action() !== null).toBe(offered))
  })

  it.each([['refs/part.stl'], ['model.stl', 'plate.3mf'], []])('does not ask to print when the Mac lists %s', async (...names) => {
    computerSide.files = names.map((rel) => ({ rel, size: 1000, modifiedMs: 1 }))
    await openChat()
    await linkIs({ kind: 'connected' })
    await screen.findByText(names.length ? 'View model' : 'No model in this chat yet.')
    expect(screen.queryByText('Make the print file')).toBeNull()
  })

  it('keeps a photo and message written while the computer is away across a relaunch, with Send off', async () => {
    computerSide.reach = false
    const message = await openChat()
    await linkIs({ kind: 'offline', detail: 'The computer did not answer.' })
    fireEvent.change(message, { target: { value: 'Make the clip 2 mm thicker' } })
    fireEvent.change(screen.getByLabelText('Choose photo'), { target: { files: [new File(['jpg'], 'clip.jpg', { type: 'image/jpeg' })] } })
    await screen.findByAltText('clip.jpg')
    expect(await screen.findByText('Reply saved on this iPhone')).toBeTruthy()
    expect(screen.getByText('Send it when your Mac is back.')).toBeTruthy()
    expect(sendButton().disabled).toBe(true)

    // The app is closed and opened again, still away from the computer.
    cleanup()
    const restored = await openChat()
    await linkIs({ kind: 'offline', detail: 'The computer did not answer.' })
    await waitFor(() => expect(restored.value).toBe('Make the clip 2 mm thicker'))
    expect(screen.getByAltText('clip.jpg')).toBeTruthy()
    expect(sendButton().disabled).toBe(true)
    expect(writes()).toEqual([])
  })

  it('warns about a send before pairing again across a relaunch and never settles or sends it on reconnect', async () => {
    const warning = 'This may have reached your Mac before you paired again. Check the chat before you send it.'
    const saved: DeviceDraft = { text: 'Make the clip thicker', pictures: [{ name: 'clip.jpg', data: 'anBn' }], sent: null, mayHaveArrived: true }
    kept.set('desk-clip', saved)
    const box = await openChat()
    expect(await screen.findByText(warning)).toBeTruthy()
    expect(box.value).toBe(saved.text)
    expect(screen.getByAltText('clip.jpg')).toBeTruthy()
    await linkIs({ kind: 'connected' })
    await waitFor(() => expect(sendButton().disabled).toBe(false))
    backToChats()
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('draft_save', { project: 'desk-clip', draft: saved }))
    cleanup()

    const restored = await openChat()
    await linkIs({ kind: 'connected' })
    await linkIs({ kind: 'offline', detail: 'Offline' })
    await linkIs({ kind: 'connected' })
    await waitFor(() => expect(sendButton().disabled).toBe(false))
    expect(screen.getByText(warning)).toBeTruthy()
    expect(writes()).toEqual([])
    fireEvent.change(restored, { target: { value: 'A different clip' } })
    expect(screen.queryByText(warning)).toBeNull()
    backToChats()
    await waitFor(() => expect(kept.get('desk-clip')).toEqual({ text: 'A different clip', pictures: saved.pictures, sent: null }))
    expect(writes()).toEqual([])
  })

  it('sends a reply from before pairing again once when the person taps Send', async () => {
    kept.set('desk-clip', { text: 'Thicker', pictures: [], sent: null, mayHaveArrived: true })
    await openChat()
    await linkIs({ kind: 'connected' })
    await waitFor(() => expect(sendButton().disabled).toBe(false))
    expect(screen.getByText(/This may have reached your Mac/)).toBeTruthy()
    fireEvent.click(sendButton())
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
    expect(screen.queryByText(/This may have reached your Mac/)).toBeNull()
    expect(writes()).toEqual(['PUT /chats/desk-clip/draft', 'POST /chats/desk-clip/send'])
  })

  it.each([
    ['the computer refuses it', () => Response.json({ error: 'The agent is still working.' }, { status: 409 })],
    ['its answer is lost and the computer never took it', lost],
  ])('keeps the warning about an earlier send when a new send fails: %s', async (_, answer) => {
    kept.set('desk-clip', { text: 'Thicker', pictures: [], sent: null, mayHaveArrived: true })
    await openChat()
    await linkIs({ kind: 'connected' })
    await waitFor(() => expect(sendButton().disabled).toBe(false))
    computerSide.nextSend = { commits: false, answer }
    fireEvent.click(sendButton())
    await waitFor(() => expect(writes()).toContain('POST /chats/desk-clip/send'))
    await linkIs({ kind: 'offline', detail: 'Offline' })
    computerSide.reach = true
    await linkIs({ kind: 'connected' })
    expect(await screen.findByText(/This may have reached your Mac/)).toBeTruthy()
    await waitFor(() => expect(kept.get('desk-clip')).toEqual({ text: 'Thicker', pictures: [], sent: null, mayHaveArrived: true }))
  })

  it('turns Send on when the computer is back, and sends nothing until the person taps it', async () => {
    kept.set('desk-clip', { text: 'Make the clip 2 mm thicker', pictures: [{ name: 'clip.jpg', data: 'anBn' }], sent: null })
    await openChat()
    await linkIs({ kind: 'offline', detail: 'The computer did not answer.' })
    expect(sendButton().disabled).toBe(true)

    await linkIs({ kind: 'connected' })
    expect(screen.queryByText(/Computer not reachable|Connecting|^Connected$/)).toBeNull()
    await waitFor(() => expect(sendButton().disabled).toBe(false))
    expect(writes()).toEqual([])

    fireEvent.click(sendButton())
    await waitFor(() => expect(writes()).toEqual(['PUT /chats/desk-clip/draft', 'POST /chats/desk-clip/send']))
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
  })

  it('settles a send whose answer was lost once the link is back, and starts no second job', async () => {
    await readyToSend()
    computerSide.nextSend = { commits: true, answer: lost }
    fireEvent.click(sendButton())
    await screen.findByText('Did your reply arrive?')
    expect(kept.get('desk-clip')?.sent).toEqual({ rev: 41, after: -1 })
    // The settle the send asked for at once found no computer, so it waits for the link.
    await waitFor(() => expect(settles()).toBe(1))
    await quietSpell()
    expect(settles()).toBe(1)
    await linkIs({ kind: 'offline', detail: 'The link dropped.' })
    expect(screen.queryByRole('button', { name: 'Check delivery' })).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByText('Make the clip 2 mm thicker')).toBeTruthy()

    computerSide.reach = true
    await linkIs({ kind: 'connected' })
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
    expect(settles()).toBe(2)
    expect(computerSide.sent).toEqual([41])
    expect(messageBox().value).toBe('')
  }, 10_000)

  it('settles a send the computer answered with an error, since it may have started it, and starts no second job', async () => {
    await readyToSend()
    computerSide.nextSend = { commits: true, answer: () => Response.json({ error: 'The chat could not be read after the send.' }, { status: 500 }) }
    fireEvent.click(sendButton())
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
    expect(settles()).toBe(1)
    expect(computerSide.sent).toEqual([41])
  })

  it('gives back a send the settle says the computer never took, with its words, and sends it as a new revision next time', async () => {
    await readyToSend()
    computerSide.nextSend = { commits: false, answer: () => Response.json({ error: 'The store could not be read.' }, { status: 500 }) }
    fireEvent.click(sendButton())
    expect(await screen.findByText('The store could not be read.')).toBeTruthy()
    await waitFor(() => expect(sendButton().disabled).toBe(false))
    expect(settles()).toBe(1)
    await waitFor(() => expect(kept.get('desk-clip')).toEqual({ text: 'Make the clip 2 mm thicker', pictures: [], sent: null }))
    expect(messageBox().value).toBe('Make the clip 2 mm thicker')

    fireEvent.click(sendButton())
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
    expect(computerSide.sent).toEqual([41, 42])
    expect(puts()).toHaveLength(2)
  })

  it.each([
    [409, 'The draft changed before it went out. Send it again.'],
    [422, 'GPT 6.1 Sol, the lead model, was retired. Choose GPT 6.3 Sol or another lead model.'],
    [423, 'The agent is still working on the last message.'],
  ])('keeps the draft and the words of a %i refusal, settles nothing, and sends the draft as a new revision next time', async (status, words) => {
    await readyToSend()
    computerSide.nextSend = { commits: false, answer: () => Response.json({ error: words }, { status }) }
    fireEvent.click(sendButton())
    expect(await screen.findByText(words)).toBeTruthy()
    await waitFor(() => expect(kept.get('desk-clip')).toEqual({ text: 'Make the clip 2 mm thicker', pictures: [], sent: null }))
    expect(computerSide.requests.filter((r) => r.includes('/settle'))).toEqual([])

    fireEvent.click(sendButton())
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
    expect(computerSide.sent).toEqual([41, 42])
  })

  it.each([
    ['a 413 from this device', () => new Response('This is too large to show on this device (over 64 MB).', { status: 413 })],
    ['a 409 with no refusal in it', () => new Response('<html>Conflict</html>', { status: 409 })],
  ])('settles a send answered with %s, since the computer may have taken it, and starts no second job', async (_, answer) => {
    await readyToSend()
    computerSide.nextSend = { commits: true, answer }
    fireEvent.click(sendButton())
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
    expect(settles()).toBe(1)
    expect(computerSide.sent).toEqual([41])
  })

  it('keeps a send unconfirmed when its settle fails, and settles again only when the link comes back or the person checks again', async () => {
    await readyToSend()
    computerSide.nextSend = { commits: true, answer: () => new Response('Upstream failed', { status: 500 }) }
    computerSide.settleAnswer = () => Response.json({ error: 'The store is busy.' }, { status: 503 })
    fireEvent.click(sendButton())
    expect(await screen.findByText('The store is busy.')).toBeTruthy()
    expect(screen.getByText("Your Mac didn't confirm the reply. The app checks when it reconnects, and won't send it twice.")).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByRole('button', { name: 'Check delivery' })).toBeTruthy()
    await quietSpell()
    expect(settles()).toBe(1)

    fireEvent.click(screen.getByRole('button', { name: /^Check/ }))
    await waitFor(() => expect(settles()).toBe(2))
    expect(kept.get('desk-clip')?.sent).toEqual({ rev: 41, after: -1 })

    computerSide.settleAnswer = null
    await linkIs({ kind: 'offline', detail: 'The link dropped.' })
    await linkIs({ kind: 'connected' })
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
    expect(settles()).toBe(3)
    expect(computerSide.sent).toEqual([41])
  }, 10_000)

  it('settles again on the new link when a settle under way fails after the link came back', async () => {
    await readyToSend()
    computerSide.nextSend = { commits: true, answer: () => new Response('Upstream failed', { status: 500 }) }
    // The first settle fails, as one sent on a link that dropped does. The next gets the computer's answer.
    computerSide.settleAnswer = () => {
      computerSide.settleAnswer = null
      return Response.json({ error: 'The link dropped mid-check.' }, { status: 503 })
    }
    const release = hold('POST /chats/desk-clip/sends/41/settle')
    fireEvent.click(sendButton())
    await waitFor(() => expect(settles()).toBe(1))
    await linkIs({ kind: 'offline', detail: 'The link dropped.' })
    await linkIs({ kind: 'connected' })
    release()

    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
    expect(settles()).toBe(2)
    expect(computerSide.sent).toEqual([41])
  })

  it.each([['{}', {}], ['null', null], ['another chat', { project: { id: 'desk-drawer' } }]])('settles a send the computer answered with %s', async (_, body) => {
    await readyToSend()
    computerSide.nextSend = { commits: true, answer: () => Response.json(body) }
    fireEvent.click(sendButton())
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
    expect(settles()).toBe(1)
  })

  it('settles a send whose answer it cannot read', async () => {
    await readyToSend()
    computerSide.nextSend = { commits: true, answer: () => new Response('<html>Sign in</html>', { status: 200 }) }
    fireEvent.click(sendButton())
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
    expect(settles()).toBe(1)
    expect(computerSide.sent).toEqual([41])
  })

  it('never takes a settle it cannot read as accepted', async () => {
    await readyToSend()
    computerSide.nextSend = { commits: false, answer: lost }
    computerSide.settleAnswer = () => Response.json({ accepted: 'yes' })
    fireEvent.click(sendButton())
    await screen.findByText('Did your reply arrive?')
    await linkIs({ kind: 'offline', detail: 'The link dropped.' })
    computerSide.reach = true
    await linkIs({ kind: 'connected' })
    await waitFor(() => expect(settles()).toBe(2))
    expect(await screen.findByText(/cannot read/)).toBeTruthy()
    expect(kept.get('desk-clip')).toEqual({ text: 'Make the clip 2 mm thicker', pictures: [], sent: { rev: 41, after: -1 } })
    expect(screen.getByText('Make the clip 2 mm thicker')).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('writes the latest words to this device before the computer gets them', async () => {
    await readyToSend()
    const release = hold('PUT /chats/desk-clip/draft')
    fireEvent.change(messageBox(), { target: { value: 'Make the clip 3 mm thicker' } })
    fireEvent.click(sendButton())
    await waitFor(() => expect(kept.get('desk-clip')?.text).toBe('Make the clip 3 mm thicker'))
    expect(computerSide.sent).toEqual([])
    release()
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
  })

  it('keeps one send for a chat opened again while it goes out', async () => {
    await readyToSend()
    const release = hold('PUT /chats/desk-clip/draft')
    fireEvent.click(sendButton())
    await screen.findByText('Sending to your Mac')
    backToChats()
    await reopen()
    expect(screen.getByText('Sending to your Mac')).toBeTruthy()
    expect(sendButton().disabled).toBe(true)
    release()
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
    expect(writes()).toEqual(['PUT /chats/desk-clip/draft', 'POST /chats/desk-clip/send'])
    expect(messageBox().value).toBe('')
  })

  it('keeps a half-typed message after the person leaves the chat and opens it again, and locks it while a send goes out', async () => {
    const message = await openChat()
    await linkIs({ kind: 'connected' })
    fireEvent.change(message, { target: { value: 'Make the clip' } })
    backToChats()
    expect((await reopen()).value).toBe('Make the clip')
    expect(kept.get('desk-clip')?.text).toBe('Make the clip')

    // Only a draft takes edits, so nothing typed during a send can be lost under it.
    const release = hold('PUT /chats/desk-clip/draft')
    fireEvent.click(sendButton())
    await screen.findByText('Sending to your Mac')
    expect(messageBox().disabled).toBe(true)
    release()
    await waitFor(() => expect(messageBox().disabled).toBe(false))
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
  })

  it('shows a draft this device could not read, never writes over it, and reads it again on Try again', async () => {
    kept.set('desk-clip', { text: 'Make the clip 2 mm thicker', pictures: [], sent: null })
    device.loadFails = 'The saved draft is damaged. expected value at line 1 column 1'
    await tapChat()
    expect(await screen.findByText(/The saved draft is damaged/)).toBeTruthy()
    expect(screen.queryByLabelText('Ask for a change')).toBeNull()
    backToChats()
    fireEvent.click(await screen.findByText('Desk cable clip'))
    expect(await screen.findByText(/The saved draft is damaged/)).toBeTruthy()
    expect(invoke.mock.calls.filter(([command]) => command === 'draft_save')).toEqual([])

    device.loadFails = null
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(messageBox().value).toBe('Make the clip 2 mm thicker'))
  })

  it('forgets the computer while a send goes out, and keeps no draft from it', async () => {
    await readyToSend()
    const release = hold('PUT /chats/desk-clip/draft')
    fireEvent.click(sendButton())
    await screen.findByText('Sending to your Mac')
    backToChats()
    await forget()
    await screen.findByText('Pair your Mac')
    release()
    await waitFor(() => expect(computerSide.requests).toContain('PUT /chats/desk-clip/draft'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(kept.has('desk-clip')).toBe(false)
    expect(computerSide.sent).toEqual([])
  })

  it('keeps no chat list that a read finishing after Forget would save', async () => {
    answerWithDrafts({ paired_computer: computer })
    const release = hold('GET /chats')
    render(<MobileApp />)
    await forget()
    await screen.findByText('Pair your Mac')
    release()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(localStorage.getItem('m3d.chats')).toBeNull()
  })

  it('says the draft is saved on this device only once a write of the current words landed', async () => {
    computerSide.reach = false
    const message = await openChat()
    await linkIs({ kind: 'offline', detail: 'The computer did not answer.' })
    fireEvent.change(message, { target: { value: 'Make the clip 2 mm thicker' } })
    // The text save waits 400 ms after the last key.
    expect(screen.getByText('Computer not reachable')).toBeTruthy()
    expect(await screen.findByText('Reply saved on this iPhone')).toBeTruthy()

    device.saveFails = 'This device could not keep the draft. No space left on device'
    fireEvent.change(message, { target: { value: 'Make the clip 3 mm thicker' } })
    expect(screen.getByText('Computer not reachable')).toBeTruthy()
    expect(screen.queryByText(/Reply saved/)).toBeNull()
    expect(await screen.findByText(/No space left on device/)).toBeTruthy()
    expect(screen.queryByText(/Reply saved/)).toBeNull()
    expect(screen.getByText('Computer not reachable')).toBeTruthy()
  }, 10_000)

  it('forgets the computer while a send waits on this device’s write, and sends nothing after it', async () => {
    await readyToSend()
    const release = holdSave()
    fireEvent.click(sendButton())
    await screen.findByText('Sending to your Mac')
    backToChats()
    await forget()
    release()
    await screen.findByText('Pair your Mac')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(writes()).toEqual([])
    expect(kept.has('desk-clip')).toBe(false)
  })

  it('opens no chat and writes no draft for it while Forget waits on a write', async () => {
    computerSide.list = [...computerSide.list, listedChat('desk-drawer', 'Desk drawer')]
    const message = await openChat()
    await linkIs({ kind: 'connected' })
    fireEvent.change(message, { target: { value: 'Make the clip' } })
    const release = holdSave()
    backToChats()
    await forget()
    backFromSettings()
    fireEvent.click(screen.getByText('Desk drawer'))
    expect(screen.queryByLabelText('Ask for a change')).toBeNull()
    fireEvent.click(button('Settings'))
    expect(button('Forgetting…')).toBeTruthy()
    release()
    await screen.findByText('Pair your Mac')
    await new Promise((resolve) => setTimeout(resolve, 50))
    const drawer = invoke.mock.calls.filter(([command, args]) => command.startsWith('draft_') && args.project === 'desk-drawer')
    expect(drawer).toEqual([])
    expect(kept.size).toBe(0)
  })

  it('stays paired with working chats and its draft when Forget fails', async () => {
    const message = await openChat()
    fireEvent.change(message, { target: { value: 'Make the clip' } })
    backToChats()
    device.forgetFails = 'The Keychain refused the pairing. User interaction is not allowed.'
    await forget()

    expect(await screen.findByText(/The Keychain refused the pairing/)).toBeTruthy()
    backFromSettings()
    expect((await reopen()).value).toBe('Make the clip')
  })

  it('takes a second tap on Forget while one runs as nothing', async () => {
    const message = await openChat()
    fireEvent.change(message, { target: { value: 'Make the clip' } })
    const release = holdSave()
    backToChats()
    device.forgetFails = 'The Keychain refused the pairing. User interaction is not allowed.'
    const forgetButton = await confirmForget()
    fireEvent.click(forgetButton)
    fireEvent.click(forgetButton)
    release()

    expect(await screen.findByText(/The Keychain refused the pairing/)).toBeTruthy()
    expect(invoke.mock.calls.filter(([command]) => command === 'forget')).toHaveLength(1)
    backFromSettings()
    expect((await reopen()).value).toBe('Make the clip')
  })

  it('keeps the newest edit when Forget fails while an older write of the draft is still landing', async () => {
    const message = await openChat()
    const release = holdSave()
    fireEvent.change(message, { target: { value: 'Make the clip 2 mm thicker' } })
    // The text save waits 400 ms after the last key, and this device holds that write.
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('draft_save', expect.objectContaining({ project: 'desk-clip' })))
    fireEvent.change(message, { target: { value: 'Make the clip 3 mm thicker' } })
    backToChats()
    device.forgetFails = 'The Keychain refused the pairing. User interaction is not allowed.'
    await forget()
    release()

    expect(await screen.findByText(/The Keychain refused the pairing/)).toBeTruthy()
    backFromSettings()
    expect((await reopen()).value).toBe('Make the clip 3 mm thicker')
    await waitFor(() => expect(kept.get('desk-clip')?.text).toBe('Make the clip 3 mm thicker'))
  })

  it('reads the chat list again after a Forget that fails, and keeps its words', async () => {
    const message = await openChat()
    fireEvent.change(message, { target: { value: 'Make the clip' } })
    const release = holdSave()
    // The list reads the computer again as it shows, and that read answers only once Forget waits.
    const listed = hold('GET /chats')
    backToChats()
    device.forgetFails = 'The Keychain refused the pairing. User interaction is not allowed.'
    await forget()
    computerSide.list = [...computerSide.list, listedChat('desk-drawer', 'Desk drawer')]
    // The computer answers while Forget waits, and that list is dropped.
    listed()
    await linkIs({ kind: 'connected' })
    release()

    // The list also reads again each time it shows, so the new chat can appear before or after the failure.
    expect((await screen.findByRole('alert')).textContent).toContain('The Keychain refused the pairing')
    backFromSettings()
    // The chat list says so too, so leaving Settings never hides that the device is still paired.
    expect(screen.getByRole('alert').textContent).toContain('The Keychain refused the pairing')
    expect(await screen.findByText('Desk drawer')).toBeTruthy()
  })

  it('keeps the link current while Forget waits, so a Forget that fails leaves Send on', async () => {
    const message = await openChat()
    fireEvent.change(message, { target: { value: 'Make the clip' } })
    backToChats()
    device.forgetFails = 'The Keychain refused the pairing. User interaction is not allowed.'
    const release = holdForget()
    await forget()
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('forget'))
    await linkIs({ kind: 'connected' })
    release()

    expect(await screen.findByText(/The Keychain refused the pairing/)).toBeTruthy()
    backFromSettings()
    await reopen()
    expect(screen.queryByText(/Computer not reachable|Connecting|^Connected$/)).toBeNull()
    await waitFor(() => expect(sendButton().disabled).toBe(false))
  })

  it('never shows the chat list kept for another pairing', async () => {
    answerWithDrafts({ paired_computer: computer })
    render(<MobileApp />)
    expect(await screen.findByText('Desk cable clip')).toBeTruthy()
    cleanup()

    // The Keychain lost the pairing, so the device pairs with another computer that has a chat of the same id.
    answerWithDrafts({ paired_computer: null, pair: { id: '49e2bb7eab54cf09', name: 'Workshop PC', origin: 'https://workshop.tail1234.ts.net/' } })
    const release = hold('GET /chats')
    render(<MobileApp />)
    await startPairing()
    qrText.value = link
    choosePicture()
    expect(await screen.findByRole('heading', { name: 'Designs' })).toBeTruthy()
    expect(screen.getByText('Loading designs from your Mac')).toBeTruthy()
    expect(screen.queryByText('Desk cable clip')).toBeNull()

    computerSide.list = [listedChat('desk-clip', 'Shelf bracket')]
    release()
    expect(await screen.findByText('Shelf bracket')).toBeTruthy()
    expect(screen.queryByText('Desk cable clip')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect(screen.getByText('Workshop PC')).toBeTruthy()
  })

  it('keeps Send off while a picked photo is read, then sends the words and the photo together', async () => {
    await readyToSend()
    fireEvent.change(screen.getByLabelText('Choose photo'), { target: { files: [new File(['jpg'], 'clip.jpg', { type: 'image/jpeg' })] } })
    expect(sendButton().disabled).toBe(true)
    fireEvent.click(sendButton())
    expect(writes()).toEqual([])

    await screen.findByAltText('clip.jpg')
    await waitFor(() => expect(sendButton().disabled).toBe(false))
    fireEvent.click(sendButton())
    await waitFor(() => expect(kept.has('desk-clip')).toBe(false))
    const sentAs = invoke.mock.calls.find(([command, args]) => command === 'draft_save' && args.draft.sent?.rev === 41)?.[1]
    expect(sentAs?.draft).toEqual({ text: 'Make the clip 2 mm thicker', pictures: [{ name: 'clip.jpg', data: btoa('jpg') }], sent: { rev: 41, after: -1 } })
    expect(computerSide.sent).toEqual([41])
  })

  it('keeps Send off while the turn runs, and shows a turn that ends after the chat was read from the event stream alone', async () => {
    const asked = { id: 1, kind: 'user', text: 'Draw it', images: [], files: [] }
    computerSide.chat = { ...view, entries: [asked], running: true, seq: 4 }
    const message = await openChat()
    await linkIs({ kind: 'connected' })
    expect(await screen.findByText('Draw it')).toBeTruthy()
    const reads = computerSide.requests.filter((r) => r === 'GET /chats/desk-clip').length
    fireEvent.change(message, { target: { value: 'Now make it blue' } })
    expect(message.value).toBe('Now make it blue')
    // The agent still works on the last message, so a send now would only be refused.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(sendButton().disabled).toBe(true)

    const answer = { id: 2, kind: 'assistant', text: 'Here is the page.', calls: [], model: { provider: 'faux', modelId: 'faux-a' } }
    await linkIs({ kind: 'event', event: { type: 'chat', ...view, entries: [answer], running: false, seq: 6 } })
    expect(await screen.findByText('Here is the page.')).toBeTruthy()
    expect(computerSide.requests.filter((r) => r === 'GET /chats/desk-clip')).toHaveLength(reads)
    await waitFor(() => expect(sendButton().disabled).toBe(false))
  })

  it('reads the model files again once a running turn ends, and only then', async () => {
    computerSide.chat = { ...view, entries: [{ id: 1, kind: 'user', text: 'Draw it', images: [], files: [] }], running: true, seq: 4 }
    await openChat()
    await linkIs({ kind: 'connected' })
    expect(await screen.findByText('Draw it')).toBeTruthy()
    const fileReads = () => computerSide.requests.filter((r) => r === 'GET /chats/desk-clip/files').length
    await waitFor(() => expect(fileReads()).toBe(1))

    computerSide.files = [{ rel: 'new.stl', size: 1000, modifiedMs: 2 }]
    await linkIs({ kind: 'event', event: { type: 'chat', ...view, running: false, seq: 6 } })
    fireEvent.click(await screen.findByRole('button', { name: 'View model' }))
    await waitFor(() => expect(viewer.loads[viewer.loads.length - 1]).toBe(`${CHAT}/files/new.stl?v=2&size=1000`))
    await linkIs({ kind: 'event', event: { type: 'chat', ...view, running: false, seq: 7 } })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(fileReads()).toBe(2)
  })

  it('keeps Send off on a chat opened again while its turn is known to run, until a view says it ended', async () => {
    kept.set('desk-clip', { text: 'Now make it blue', pictures: [], sent: null })
    const asked = { id: 1, kind: 'user', text: 'Draw it', images: [], files: [] }
    computerSide.chat = { ...view, entries: [asked], running: true, seq: 4 }
    await openChat()
    await linkIs({ kind: 'connected' })
    expect(await screen.findByText('Draw it')).toBeTruthy()
    backToChats()

    const release = hold('GET /chats/desk-clip')
    expect((await reopen()).value).toBe('Now make it blue')
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(sendButton().disabled).toBe(true)

    computerSide.chat = { ...view, entries: [asked], running: false, seq: 6 }
    release()
    await waitFor(() => expect(sendButton().disabled).toBe(false))
  })

  it('turns Send on for a chat opened again after its turn ended while the chat list showed', async () => {
    kept.set('desk-clip', { text: 'Now make it blue', pictures: [], sent: null })
    const asked = { id: 1, kind: 'user', text: 'Draw it', images: [], files: [] }
    computerSide.chat = { ...view, entries: [asked], running: true, seq: 4 }
    await openChat()
    await linkIs({ kind: 'connected' })
    expect(await screen.findByText('Draw it')).toBeTruthy()
    backToChats()
    // The turn ends while the chat list shows.
    await linkIs({ kind: 'event', event: { type: 'chat', ...view, entries: [asked], running: false, seq: 6 } })

    hold('GET /chats/desk-clip')
    expect((await reopen()).value).toBe('Now make it blue')
    await waitFor(() => expect(sendButton().disabled).toBe(false))
  })

  it('keeps Send off for a chat opened again after its turn started while the chat list showed', async () => {
    kept.set('desk-clip', { text: 'Now make it blue', pictures: [], sent: null })
    const asked = { id: 1, kind: 'user', text: 'Draw it', images: [], files: [] }
    await openChat()
    await linkIs({ kind: 'connected' })
    await waitFor(() => expect(sendButton().disabled).toBe(false))
    backToChats()
    // A turn starts while the chat list shows, from the computer or another device.
    await linkIs({ kind: 'event', event: { type: 'chat', ...view, entries: [asked], running: true, seq: 6 } })

    hold('GET /chats/desk-clip')
    expect((await reopen()).value).toBe('Now make it blue')
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(sendButton().disabled).toBe(true)
  })

  it('turns Send on from a newer whole read of the chat, and the tap sends, so Send and the send agree', async () => {
    kept.set('desk-clip', { text: 'Now make it blue', pictures: [], sent: null })
    const asked = { id: 1, kind: 'user', text: 'Draw it', images: [], files: [] }
    await openChat()
    await linkIs({ kind: 'connected' })
    await waitFor(() => expect(sendButton().disabled).toBe(false))
    backToChats()
    await linkIs({ kind: 'event', event: { type: 'chat', ...view, entries: [asked], running: true, seq: 50 } })

    computerSide.chat = { ...view, entries: [asked], running: false, seq: 60 }
    await reopen()
    await waitFor(() => expect(sendButton().disabled).toBe(false))
    fireEvent.click(sendButton())
    await waitFor(() => expect(writes()).toContain('POST /chats/desk-clip/send'))
  })

  it('keeps Send on when a whole read that started before a newer idle event lands after it', async () => {
    kept.set('desk-clip', { text: 'Now make it blue', pictures: [], sent: null })
    const asked = { id: 1, kind: 'user', text: 'Draw it', images: [], files: [] }
    computerSide.chat = { ...view, entries: [asked], running: true, seq: 10 }
    const release = hold('GET /chats/desk-clip')
    await openChat()
    await linkIs({ kind: 'connected' })
    // The turn ends before the read that saw it running answers.
    await linkIs({ kind: 'event', event: { type: 'chat', ...view, entries: [asked], running: false, seq: 11 } })
    await waitFor(() => expect(sendButton().disabled).toBe(false))

    release()
    await waitFor(() => expect(computerSide.requests.filter((r) => r === 'GET /chats/desk-clip')).toHaveLength(1))
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(sendButton().disabled).toBe(false)
  })

  it('reads the model files again when the turn ends before the chat was first read, and not for a repeated end', async () => {
    computerSide.chat = { ...view, entries: [{ id: 1, kind: 'user', text: 'Draw it', images: [], files: [] }], running: true, seq: 4 }
    const release = hold('GET /chats/desk-clip')
    await openChat()
    await linkIs({ kind: 'connected' })
    const fileReads = () => computerSide.requests.filter((r) => r === 'GET /chats/desk-clip/files').length
    await waitFor(() => expect(fileReads()).toBe(1))

    computerSide.files = [{ rel: 'new.stl', size: 1000, modifiedMs: 2 }]
    const answer = { id: 2, kind: 'assistant', text: 'Here is the clip.', calls: [], model: { provider: 'faux', modelId: 'faux-a' } }
    await linkIs({ kind: 'event', event: { type: 'chat', ...view, entries: [answer], running: false, seq: 6 } })
    // The held read answers with the chat as it was before the turn ended.
    release()
    expect(await screen.findByText('Draw it')).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'View model' }))
    await waitFor(() => expect(viewer.loads[viewer.loads.length - 1]).toBe(`${CHAT}/files/new.stl?v=2&size=1000`))
    await linkIs({ kind: 'event', event: { type: 'chat', ...view, entries: [answer], running: false, seq: 7 } })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(fileReads()).toBe(2)
  })

  it('loads the shown model again when a turn rebuilt it in place, and not when it is unchanged', async () => {
    viewer.loads = []
    computerSide.chat = { ...view, entries: [{ id: 1, kind: 'user', text: 'Draw it', images: [], files: [] }], running: true, seq: 4 }
    computerSide.files = [
      { rel: 'clip.stl', size: 1000, modifiedMs: 1 },
      { rel: 'base.stl', size: 1000, modifiedMs: 1 },
    ]
    await openChat()
    await linkIs({ kind: 'connected' })
    fireEvent.click(await screen.findByRole('button', { name: 'View model' }))
    fireEvent.click(await screen.findByRole('button', { name: 'base.stl' }))
    await waitFor(() => expect(viewer.loads[viewer.loads.length - 1]).toBe(`${CHAT}/files/base.stl?v=1&size=1000`))

    const fileReads = () => computerSide.requests.filter((r) => r === 'GET /chats/desk-clip/files').length
    const ended = async (id: number, seq: number) => {
      const reads = fileReads()
      await linkIs({ kind: 'event', event: { type: 'chat', ...view, entries: [{ id, kind: 'assistant', text: `Answer ${id}`, calls: [], model: { provider: 'anthropic', modelId: 'claude-opus-5-5' } }], running: false, seq } })
      await waitFor(() => expect(fileReads()).toBe(reads + 1))
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    }
    computerSide.files = [
      { rel: 'clip.stl', size: 1000, modifiedMs: 1 },
      { rel: 'base.stl', size: 1000, modifiedMs: 2 },
    ]
    await ended(2, 6)
    expect(viewer.loads[viewer.loads.length - 1]).toBe(`${CHAT}/files/base.stl?v=2&size=1000`)
    expect(screen.getByRole('button', { name: 'base.stl', pressed: true })).toBeTruthy()

    const loads = viewer.loads.length
    await ended(3, 7)
    expect(viewer.loads).toHaveLength(loads)
  })
})

describe('live news and the read of a chat', () => {
  const said = (id: number, kind: 'user' | 'assistant', text: string): ChatEntry =>
    kind === 'user' ? { id, kind, text, images: [], files: [] } : { id, kind, text, calls: [], model: SOL }
  let answer = (_: Response) => {}
  const start = async () => {
    answerWithDrafts({ paired_computer: computer })
    computerAnswers(chats, {
      '/api/v1/chats/desk-clip': () => new Promise<Response>((resolve) => (answer = resolve)),
      '/api/v1/chats/desk-clip/files': () => Response.json([]),
      '/api/v1/models': () => Response.json([]),
    })
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    fireEvent.click(await screen.findByRole('button', { name: 'Desk cable clip' }))
    await screen.findByTestId('messages')
  }
  const read = (seq: number, entries: ChatEntry[]) => act(async () => answer(Response.json({ ...deskClip, seq, entries })))
  const news = (seq: number, entries: ChatEntry[]) => linkIs({ kind: 'event', event: { type: 'chat', ...deskClip, seq, entries } })
  const shown = () => ['First ask', 'First answer', 'Missed ask', 'Missed answer', 'Newest answer'].filter((text) => screen.queryByText(text))

  it('shows the chat whole before what is said after it, at first and after the link was down', async () => {
    await start()
    const first = [said(1, 'user', 'First ask'), said(2, 'assistant', 'First answer')]
    await news(5, [said(2, 'assistant', 'First answer')])
    expect(shown()).toEqual([])
    await read(4, first.slice(0, 1))
    expect(shown()).toEqual(['First ask', 'First answer'])

    await linkIs({ kind: 'offline', detail: 'Disconnected' })
    await linkIs({ kind: 'connected' })
    const missed = [said(3, 'user', 'Missed ask'), said(4, 'assistant', 'Missed answer')]
    await news(9, [said(5, 'assistant', 'Newest answer')])
    expect(shown()).toEqual(['First ask', 'First answer'])
    await read(8, [...first, ...missed])
    expect(shown()).toEqual(['First ask', 'First answer', 'Missed ask', 'Missed answer', 'Newest answer'])
    await news(10, [said(6, 'assistant', 'And one more')])
    expect(screen.getByText('And one more')).toBeTruthy()
  })

  it('waits for the whole chat when the drop, the return and the first news come together', async () => {
    await start()
    const first = [said(1, 'user', 'First ask'), said(2, 'assistant', 'First answer')]
    await read(4, first)
    // One batch outside act, as the native channel delivers it, so the screen redraws only after the news.
    stream.heard?.({ kind: 'offline', detail: 'Disconnected' })
    stream.heard?.({ kind: 'connected' })
    stream.heard?.({ kind: 'event', event: { type: 'chat', ...deskClip, seq: 9, entries: [said(4, 'assistant', 'Missed answer')] } })
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(shown()).toEqual(['First ask', 'First answer'])
    await read(10, [...first, said(3, 'user', 'Missed ask'), said(4, 'assistant', 'Missed answer')])
    expect(shown()).toEqual(['First ask', 'First answer', 'Missed ask', 'Missed answer'])
  })

  it('keeps the model names of the newest read when an older one answers last', async () => {
    await start()
    const named = (name: string) => Response.json({ ...deskClip, seq: 4, entries: [said(2, 'assistant', 'First answer')], modelNames: [{ provider: 'anthropic', modelId: 'claude-opus-5-5', name }] })
    const older = answer
    await linkIs({ kind: 'offline', detail: 'Disconnected' })
    await linkIs({ kind: 'connected' })
    await act(async () => answer(named('New name')))
    fireEvent.click(screen.getByRole('button', { name: 'Design menu' }))
    fireEvent.click(screen.getByRole('button', { name: /Who does the work/ }))
    expect(await screen.findByRole('button', { name: 'Lead: New name' })).toBeTruthy()
    await act(async () => older(named('Old name')))
    expect(screen.getByRole('button', { name: 'Lead: New name' })).toBeTruthy()
  })

  it('keeps what it shows when the read fails, and shows all of it after Try again', async () => {
    await start()
    await read(1, [said(1, 'user', 'First ask')])
    await linkIs({ kind: 'offline', detail: 'Disconnected' })
    await linkIs({ kind: 'connected' })
    await news(5, [said(5, 'assistant', 'Newest answer')])
    await act(async () => answer(Response.json({ error: 'The store could not be read.' }, { status: 500 })))
    expect(await screen.findByText('The store could not be read.')).toBeTruthy()
    expect(shown()).toEqual(['First ask'])
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await read(6, [said(1, 'user', 'First ask'), said(3, 'user', 'Missed ask'), said(5, 'assistant', 'Newest answer')])
    expect(shown()).toEqual(['First ask', 'Missed ask', 'Newest answer'])
    expect(screen.queryByText('The store could not be read.')).toBeNull()
  })

  it('goes on with live news when the read after a send fails and the link never dropped', async () => {
    let reads = 0
    answerWithDrafts({ paired_computer: computer })
    vi.stubGlobal('fetch', async (url: string, init?: { method?: string }) => {
      const path = url.replace('m3dremote://localhost/api/v1', '')
      if (path === '/chats') return chats()
      if (path === '/chats/desk-clip' && ++reads > 1) return Response.json({ error: 'The store could not be read.' }, { status: 500 })
      if (path === '/chats/desk-clip') return Response.json({ ...deskClip, seq: 1, entries: [said(1, 'user', 'First ask'), said(2, 'assistant', 'First answer')] })
      if (path === '/chats/desk-clip/draft') return Response.json({ rev: 7 })
      if (path === '/chats/desk-clip/send') return Response.json({ project: { id: 'desk-clip' } })
      return init?.method === undefined ? Response.json([]) : new Response('Not found', { status: 404 })
    })
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    fireEvent.click(await screen.findByRole('button', { name: 'Desk cable clip' }))
    await screen.findByText('First answer')
    fireEvent.change(messageBox(), { target: { value: 'Newest ask' } })
    await waitFor(() => expect(sendButton().disabled).toBe(false))
    fireEvent.click(sendButton())
    await waitFor(() => expect(reads).toBe(2))
    await news(5, [said(3, 'user', 'Missed ask'), said(4, 'assistant', 'Newest answer')])
    expect(shown()).toEqual(['First ask', 'First answer', 'Missed ask', 'Newest answer'])
    expect(screen.queryByText('The store could not be read.')).toBeNull()
  })

  it('never calls a step stopped because its turn ended while the chat is read again', async () => {
    const step: ChatEntry = { id: 2, kind: 'assistant', text: '', calls: [{ id: 'a', name: 'run', args: { args: ['clip.py'] } }], model: SOL }
    const done: ChatEntry = { id: 3, kind: 'tool', name: 'run', callId: 'a', text: 'Built.', failed: false }
    await start()
    const working = { ...deskClip, running: true, entries: [said(1, 'user', 'First ask'), step] }
    await act(async () => answer(Response.json({ ...working, seq: 1 })))
    await screen.findByText('First ask')
    fireEvent.click(screen.getByRole('button', { name: 'See the steps so far' }))
    const steps = screen.getByRole('dialog')
    expect(steps.textContent).toContain('Building and checking')
    await linkIs({ kind: 'offline', detail: 'Disconnected' })
    await linkIs({ kind: 'connected' })
    await news(5, [done, said(4, 'assistant', 'Newest answer')])
    expect(screen.queryByText(/stopped/i)).toBeNull()
    // The line under the title says the same as the chat below it.
    const design = within(screen.getByTestId('messages').closest('section')!)
    expect(design.getAllByText('Working · building and checking').length).toBeGreaterThan(0)
    expect(design.queryByText('No model yet')).toBeNull()
    expect(steps.textContent).toContain('Building and checking')
    await read(4, [...working.entries, done])
    expect(steps.textContent).toContain('Built and checked')
    expect(shown()).toEqual(['First ask', 'Newest answer'])
    expect(screen.queryByText(/stopped/i)).toBeNull()
  })

  it('takes an error about a link away with Try again', async () => {
    await start()
    await read(1, [said(1, 'assistant', '[The guide](https://example.com)')])
    fireEvent.click(screen.getByRole('link', { name: 'The guide' }))
    expect(await screen.findByText(/No app opens this link/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(screen.queryByText(/No app opens this link/)).toBeNull()
  })
})

describe('the phone conversation', () => {
  const request: ChatEntry = { id: 1, kind: 'user', text: 'Make a clip.', images: ['refs/top.jpg'], files: ['refs/part.stl'] }
  const reply = (id: number, text: string, calls: { id: string; name: string; args: unknown }[] = []) =>
    ({ id, kind: 'assistant' as const, text, calls, model: SOL })
  const write = { id: 'a', name: 'write', args: { path: 'clip.py' } }
  const run = { id: 'b', name: 'run', args: { args: ['clip.py'] } }
  const result: ChatEntry = { id: 3, kind: 'tool', name: 'write', callId: 'a', text: 'Saved clip.py', failed: false }
  const start = async (change: Partial<MobileChatView>) => {
    answerWithDrafts({ paired_computer: computer })
    computerAnswers(chats, {
      '/api/v1/chats/desk-clip': () => Response.json({ ...deskClip, ...change }),
      '/api/v1/chats/desk-clip/files': () => Response.json([]),
      '/api/v1/models': () => Response.json([]),
    })
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    fireEvent.click(await screen.findByRole('button', { name: 'Desk cable clip' }))
    const messages = await screen.findByTestId('messages')
    await waitFor(() => expect(messages.textContent).not.toBe(''))
    return messages
  }

  it('names no AI in its own words, and shows what a person, the agent and a tool wrote as they wrote it', async () => {
    const asked = 'Engrave Opus 5.5 on the clip.'
    const messages = await start({
      modelNames: [{ ...SOL, name: 'Remote model' }],
      entries: [
        { id: 0, kind: 'imported', role: 'assistant', text: 'Earlier answer.' },
        { ...request, text: asked, files: ['refs/gpt-6.1-sol-badge.stl'] },
        reply(2, 'I will **check**.', [write]),
        result,
        reply(4, 'I found the edge.', [{ id: 'c', name: 'helper', args: { task: 'Check the clip' } }]),
        { id: 5, kind: 'tool', name: 'helper', callId: 'c', text: 'It holds.', failed: false, handoff: { helper: ASTRA, startedMs: 0, conversation: 2, task: 't' } },
        reply(6, 'The badge says Remote model.'),
      ],
    })
    const chat = within(messages)
    expect(chat.getByText(asked)).toBeTruthy()
    expect(chat.getByText('gpt-6.1-sol-badge.stl')).toBeTruthy()
    expect(chat.getByText('The badge says Remote model.')).toBeTruthy()
    expect(messages.textContent).not.toMatch(/Astra|gpt-6-astra/)
    expect(chat.getAllByText('Materialize 3D')).toHaveLength(2)
    expect(chat.getByText('check').tagName).toBe('STRONG')
    expect(chat.getByText('top.jpg')).toBeTruthy()
    expect(messages.textContent).not.toMatch(/clip\.py|found the edge|Check the clip/)
    fireEvent.click(chat.getByRole('button', { name: 'See the steps' }))
    const steps = screen.getByRole('dialog', { name: 'Steps' })
    expect(steps.textContent).toContain('Got help with a smaller job')
    expect(within(steps).getByText(/found the edge/).closest('li')?.textContent).toContain('Worked on the model')
    expect(steps.textContent).not.toMatch(/Astra|gpt-6/)
    for (const summary of within(steps).getAllByText('Details')) {
      expect(summary.closest('details')?.open).toBe(false)
      fireEvent.click(summary)
    }
    expect(steps.textContent).toContain('Saved clip.py')
    expect(steps.textContent).toContain('Check the clip')
  })

  it('follows the newest running step while an older turn keeps its own steps', async () => {
    const messages = await start({
      running: true,
      entries: [request, reply(2, '', [write]), result, reply(4, 'Here it is.'), { ...request, id: 5, text: 'Change it.' }],
    })
    const design = within(messages.closest('section')!)
    expect(design.getByText('Working')).toBeTruthy()
    expect(design.getByText('You can write while your Mac works, or close the app. The work goes on.')).toBeTruthy()
    const event = (seq: number, entries: ChatEntry[], running = true) =>
      linkIs({ kind: 'event', event: { type: 'chat', ...deskClip, seq, entries, running } })
    const newest = [reply(6, '', [run, write]), reply(7, 'Checking the print file.', [{ id: 's', name: 'slice', args: { output: 'clip.3mf' } }])]
    await event(2, newest.slice(0, 1))
    expect(design.getByText('Working · working on the model')).toBeTruthy()
    fireEvent.click(design.getByRole('button', { name: 'See the steps' }))
    expect(screen.getByRole('dialog').textContent).not.toContain('Building and checking')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    const opener = design.getByRole('button', { name: 'See the steps so far' })
    fireEvent.click(opener)
    const dialog = screen.getByRole('dialog', { name: 'Steps so far' })
    expect(within(dialog).getByText('Desk cable clip')).toBeTruthy()
    await event(3, newest.slice(1))
    expect(within(dialog).getByText('Making the print file').closest('[aria-live="polite"]')).toBeTruthy()
    await linkIs({ kind: 'offline', detail: 'Disconnected' })
    expect(within(dialog).getByText('Was working when last seen')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Return to chat' }))
    expect(document.activeElement).toBe(opener)
    expect(design.getByText('Was working when last seen')).toBeTruthy()
    expect(design.queryByText(/The work goes on/)).toBeNull()
    await linkIs({ kind: 'connected' })
    await event(4, newest, false)
    expect(design.getAllByRole('button', { name: 'See the steps' })).toHaveLength(2)
  })

  it('keeps the steps a person opened on their turn, at first and after a gap in the link', async () => {
    let answer = (_: Response) => {}
    answerWithDrafts({ paired_computer: computer })
    computerAnswers(chats, {
      '/api/v1/chats/desk-clip': () => new Promise<Response>((resolve) => (answer = resolve)),
      '/api/v1/chats/desk-clip/files': () => Response.json([]),
      '/api/v1/models': () => Response.json([]),
    })
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    fireEvent.click(await screen.findByRole('button', { name: 'Desk cable clip' }))
    const whole = async (seq: number, entries: ChatEntry[]) => act(async () => answer(Response.json({ ...deskClip, seq, running: true, entries })))
    const event = (seq: number, entries: ChatEntry[]) => linkIs({ kind: 'event', event: { type: 'chat', ...deskClip, seq, running: true, entries } })
    const openers = () => screen.queryAllByRole('button', { name: /^See the steps/ }).map((button) => button.textContent)
    // Some AI services number their calls from the start again in each turn, so every call here has the same id.
    const ask = (id: number, text: string): ChatEntry => ({ ...request, id, text })
    const first = [request, reply(2, 'First.', [write]), result]
    const second = [ask(5, 'Change it.'), reply(6, '', [{ ...run, id: write.id }])]

    // The newest step arrives before the chat, without the message that began its turn.
    await event(2, second.slice(1))
    expect(await screen.findByTestId('messages')).toBeTruthy()
    expect(openers()).toEqual([])
    await whole(3, [...first, ...second])
    await waitFor(() => expect(openers()).toEqual(['See the steps', 'See the steps so far']))
    fireEvent.click(screen.getByRole('button', { name: 'See the steps so far' }))
    const dialog = screen.getByRole('dialog', { name: 'Steps so far' })
    expect(dialog.textContent).toContain('Building and checking')

    // The link drops, a whole turn goes by, and the next one is heard before the chat is read again.
    await linkIs({ kind: 'offline', detail: 'Disconnected' })
    await linkIs({ kind: 'connected' })
    const missed = [{ ...result, id: 7, name: 'run' }, reply(8, 'Second.'), ask(9, 'Once more.'), reply(10, 'Third.', [{ ...write, name: 'read', args: { path: 'a.stl' } }]), { ...result, id: 11, name: 'read' }]
    const fourth = [ask(12, 'And again.'), reply(13, '', [{ id: write.id, name: 'slice', args: { output: 'clip.3mf' } }])]
    await event(9, fourth)
    expect(dialog.textContent).toContain('Building and checking')
    expect(dialog.textContent).not.toContain('Making the print file')
    await whole(10, [...first, ...second, ...missed, ...fourth])
    await waitFor(() => expect(openers()).toHaveLength(4))
    expect(dialog.textContent).toContain('Built and checked')
    expect(dialog.textContent).not.toMatch(/Looked at|Making the print file/)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Return to chat' }))
    expect(document.activeElement).toBe(screen.getAllByRole('button', { name: /^See the steps/ })[1])
  })

  it('keeps a finished turn finished while the news of the next one waits for a read', async () => {
    let answer = (_: Response) => {}
    let reads = 0
    answerWithDrafts({ paired_computer: computer })
    const finished = [request, reply(2, 'First.', [write]), result]
    computerAnswers(chats, {
      '/api/v1/chats/desk-clip': () => (++reads === 1 ? Response.json({ ...deskClip, entries: finished }) : new Promise<Response>((resolve) => (answer = resolve))),
      '/api/v1/chats/desk-clip/files': () => Response.json([]),
      '/api/v1/models': () => Response.json([]),
    })
    render(<MobileApp />)
    await linkIs({ kind: 'connected' })
    fireEvent.click(await screen.findByRole('button', { name: 'Desk cable clip' }))
    await screen.findByRole('button', { name: 'See the steps' })
    await linkIs({ kind: 'offline', detail: 'Disconnected' })
    await linkIs({ kind: 'connected' })
    const next = [{ ...request, id: 5, text: 'Change it.' }, reply(6, '', [run])]
    await linkIs({ kind: 'event', event: { type: 'chat', ...deskClip, seq: 5, running: true, entries: next } })
    expect(screen.getAllByRole('button', { name: /^See the steps/ }).map((button) => button.textContent)).toEqual(['See the steps'])
    expect(screen.queryByText(/The work goes on/)).toBeNull()
    await act(async () => answer(Response.json({ ...deskClip, seq: 6, running: true, entries: [...finished, ...next] })))
    expect(await screen.findByText('Working · building and checking')).toBeTruthy()
  })

  it('keeps Details open on the step a person opened when the step before it joins an older one', async () => {
    const steps = (end: ChatEntry[]) => [
      request, reply(2, '', [write]), result, reply(4, '', [{ ...write, id: 'b' }, { ...run, id: 'c' }]), ...end,
    ]
    const messages = await start({ running: true, entries: steps([]) })
    fireEvent.click(within(messages).getByRole('button', { name: 'See the steps so far' }))
    const dialog = screen.getByRole('dialog')
    const details = () => within(dialog).getAllByRole('listitem').map((row) => [row.querySelector('strong')?.textContent, row.querySelector('details')?.open])
    within(dialog).getAllByRole('listitem')[2].querySelector('details')!.open = true
    expect(details()).toEqual([['Worked on the model', false], ['Working on the model', false], ['Building and checking', true]])
    await linkIs({ kind: 'event', event: { type: 'chat', ...deskClip, seq: 2, running: true, entries: [{ ...result, id: 5, callId: 'b' }] } })
    expect(details()).toEqual([['Worked on the model (2)', false], ['Building and checking', true]])
  })

  it('keeps Details open on a running step that ends and joins the one before it', async () => {
    const steps = [request, reply(2, '', [write]), result, reply(4, '', [{ ...write, id: 'b' }])]
    const messages = await start({ running: true, entries: steps })
    fireEvent.click(within(messages).getByRole('button', { name: 'See the steps so far' }))
    const dialog = screen.getByRole('dialog')
    const details = () => within(dialog).getAllByRole('listitem').map((row) => [row.querySelector('strong')?.textContent, row.querySelector('details')?.open])
    await act(async () => {
      within(dialog).getAllByRole('listitem')[1].querySelector('details')!.open = true
    })
    expect(details()).toEqual([['Worked on the model', false], ['Working on the model', true]])
    await linkIs({ kind: 'event', event: { type: 'chat', ...deskClip, seq: 2, running: true, entries: [{ ...result, id: 5, callId: 'b' }] } })
    expect(details()).toEqual([['Worked on the model (2)', true]])
    await act(async () => {
      within(dialog).getByRole('listitem').querySelector('details')!.open = false
    })
    await linkIs({ kind: 'event', event: { type: 'chat', ...deskClip, seq: 3, running: true, entries: [reply(6, '', [{ ...run, id: 'c' }])] } })
    expect(details()).toEqual([['Worked on the model (2)', false], ['Building and checking', false]])
  })

  it('counts adjacent checks, keeps their results in order and distinguishes a failed step from a failed turn', async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 2, max: 12 }), async (count) => {
      const checks = Array.from({ length: count }, (_, i) => ({ ...run, id: String(i) }))
      const messages = await start({ entries: [
        request, reply(2, '', [...checks, write, { name: 'read', id: 'd', args: { path: 'base.stl' } }]),
        ...checks.map(({ id }, i) => ({ ...result, id: i + 3, callId: id, name: 'run', text: `Result ${i}` })),
        { ...result, id: count + 3, failed: true, text: 'Permission denied' },
      ] })
      expect(messages.textContent).not.toContain('That did not work.')
      fireEvent.click(within(messages).getByRole('button', { name: 'See the steps' }))
      const steps = within(screen.getByRole('dialog')).getAllByRole('listitem')
      expect(steps).toHaveLength(3)
      expect(steps[0].textContent).toContain(`Built and checked (${count})`)
      expect(steps[0].textContent).toContain('uv clip.py')
      expect(steps[0].textContent?.match(/Result \d+/g)).toEqual(checks.map(({ id }) => `Result ${id}`))
      expect(steps[1].textContent).toContain('Could not work on the model')
      expect(steps[2].textContent).toContain('Stopped looking at your files')
    }).afterEach(cleanup), { numRuns: 5 })
  }, 10_000)

  it('explains a failed turn in place and keeps the error behind Details', async () => {
    const messages = await start({ waiting: { kind: 'error', detail: 'Error 500 from Astra', fix: 'Try again' } })
    expect(within(messages).getByText('That did not work.')).toBeTruthy()
    expect(messages.textContent).toContain('Try again on your Mac or ask for the change again here.')
    expect(within(messages).getByText('Error 500 from Astra').closest('details')?.open).toBe(false)
    expect(within(messages).queryByRole('button')).toBeNull()
  })

  it('shows what the Mac needs even before the first message arrives', async () => {
    const messages = await start({ entries: [], waiting: { kind: 'error', detail: 'Materialize 3D was updated.', fix: 'Go on' } })
    expect(messages.textContent).toContain('Choose Go on in this chat on your Mac.')
  })

  it('explains a sign-in even during a running helper, then lets the person replace a retired lead', async () => {
    const fix = 'Sign in to Anthropic. The helper picks up where it stopped.'
    const helping = reply(2, '', [{ id: 'c', name: 'helper', args: { task: 'Check the clip' } }])
    const messages = await start({ running: true, entries: [request, helping], waiting: { kind: 'login', provider: 'anthropic', name: 'Anthropic', fix } })
    const design = within(messages.closest('section')!)
    expect(design.getByText('Paused · your Mac needs you')).toBeTruthy()
    expect(design.queryByText(/^Working/)).toBeNull()
    fireEvent.click(design.getByRole('button', { name: 'See the steps so far' }))
    expect(screen.getByRole('dialog').textContent).toContain('Paused · your Mac needs you')
    fireEvent.click(screen.getByRole('button', { name: 'Return to chat' }))
    expect(messages.textContent).toContain('On your Mac')
    expect(messages.textContent).toContain(fix)
    expect(messages.textContent).not.toContain('The work goes on')
    await linkIs({ kind: 'event', event: { type: 'chat', ...deskClip, entries: [], seq: 2, waiting: {
      kind: 'error', detail: 'Astra was retired.', fix: 'Try again', retired: { role: 'lead', model: ASTRA, replacement: SOL },
    } } })
    expect(messages.textContent).toContain('Your next message')
    fireEvent.click(within(messages).getByRole('button', { name: 'Choose another AI' }))
    expect(screen.getByRole('dialog', { name: 'Choose an AI' })).toBeTruthy()
    expect(messages.textContent).not.toContain('Sign in')
    expect(within(messages).getByText('Astra was retired.').closest('details')?.open).toBe(false)
  })
})

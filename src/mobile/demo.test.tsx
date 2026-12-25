// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const { qrText, viewer } = vi.hoisted(() => ({
  viewer: { loads: [] as string[] },
  qrText: { value: null as string | null },
}))
vi.mock('@tauri-apps/api/core', async () => (await import('./computerMock')).tauriCore())
// jsdom has no WebGL, so the viewer only records the address it was given.
vi.mock('../studio/ModelView', async () => {
  const { useEffect } = await import('react')
  return {
    default: function ModelView({ url }: { url: string }) {
      useEffect(() => void viewer.loads.push(url), [url])
      return <div data-testid="model-view" />
    },
  }
})
vi.mock('@tauri-apps/plugin-barcode-scanner', () => ({ Format: { QRCode: 'QR_CODE' } }))
vi.mock('./qr', () => ({ readQrPicture: async () => qrText.value }))
vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
Element.prototype.scrollIntoView = () => {}
HTMLDialogElement.prototype.showModal = function () { this.open = true }

import { answerWithDrafts, computer, invoke, stream } from './computerMock'
import MobileApp from './MobileApp'
import privacy from '../../site/src/privacy.tsx?raw'

/** Every request that left the window for the network, by address. */
const requests: string[] = []
const network = (answer: (url: string) => Response) =>
  vi.stubGlobal('fetch', async (url: string) => {
    requests.push(url)
    return answer(url)
  })

const realChats = [
  {
    id: 'desk-clip',
    title: 'Desk cable clip',
    createdMs: 0,
    lead: { provider: 'anthropic', modelId: 'claude-opus-5-5' },
    helper: null,
    status: { running: false, printed: false, printFiles: 0, parts: 0, lastMs: 0 },
  },
]

afterEach(async () => {
  cleanup()
  await new Promise((resolve) => setTimeout(resolve, 0))
  invoke.mockReset()
  requests.length = 0
  viewer.loads.length = 0
  stream.heard = null
  localStorage.clear()
})

describe('the demo', () => {
  const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  async function start() {
    network(() => new Response('Not found', { status: 404 }))
    answerWithDrafts({ paired_computer: null, pair: computer })
    render(<MobileApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'Try a demo' }))
    await screen.findByRole('heading', { name: 'Designs' })
  }

  it('offers four sample designs at distinct stages without suggesting a Mac is connected', async () => {
    await start()
    const stages = [
      ['Twist planter', 'Ready to print'],
      ['Bud vase', 'Working · checking the walls'],
      ['Pencil cup', 'Model made · no print file yet'],
      ['Ripple bowl', 'Printed · you marked it'],
    ]
    for (const [name, stage] of stages) {
      const row = await screen.findByRole('button', { name })
      expect(row.textContent).toContain(stage)
    }
    expect(screen.queryByText(/Start new designs on your Mac|Synced|New design/)).toBeNull()
    tap('Library')
    expect(screen.getAllByRole('listitem')).toHaveLength(4)
    fireEvent.click(screen.getByRole('radio', { name: 'Print files' }))
    expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual(['Twist planter Ready to print'])
  })

  it.each([
    ['Twist planter', 'drain hole', 'planter.3mf'],
    ['Bud vase', 'prepared example', 'vase.stl'],
    ['Pencil cup', 'pencils', 'cup.stl'],
    ['Ripple bowl', 'ripple', 'bowl.stl'],
  ])('opens %s with its model and steps, without write or share actions', async (name, answer, file) => {
    await start()
    fireEvent.click(await screen.findByRole('button', { name }))
    await screen.findByText(new RegExp(answer, 'i'), { selector: '.msg-agent p' })
    await waitFor(() => expect(viewer.loads[viewer.loads.length - 1]?.endsWith('#/' + file)).toBe(true))
    expect(screen.queryByRole('button', { name: /reply|print|Share|Stop|Design menu|photo/i })).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByText(/while your Mac works/)).toBeNull()
    const working = name === 'Bud vase'
    tap(working ? 'See the steps so far' : 'See the steps')
    expect(screen.getByRole('dialog').textContent).toContain(working ? 'Building and checking' : 'Built and checked')
    expect(screen.getByRole('dialog').textContent).toContain('Demo · Resets on exit')
    expect(requests).toEqual([])
    expect(invoke.mock.calls.map(([command]) => command)).toEqual(['paired_computer'])
  })

  it('names both models in Files and offers only the local print example', async () => {
    await start()
    tap('Twist planter')
    fireEvent.click(await screen.findByRole('button', { name: 'View files' }))
    const files = screen.getByRole('dialog', { name: 'Files' })
    expect(files.textContent).toContain('2 parts')
    for (const name of ['planter.3mf', 'planter.stl', 'saucer.stl']) expect(screen.getByRole('button', { name })).toBeTruthy()
    expect(files.textContent).not.toMatch(/Mark as printed|Share|your Mac/)
  })

  it('opens the full sample list from the guide even after a search', async () => {
    await start()
    tap('Search designs')
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nothing' } })
    expect(screen.getByText('No matches')).toBeTruthy()
    tap('Settings')
    expect(screen.getByRole('button', { name: 'Help and privacy' })).toBeTruthy()
    tap('Demo guide')
    expect(screen.getByText('Try a sample design')).toBeTruthy()
    tap('Open sample designs')
    expect(screen.queryByText('No matches')).toBeNull()
    expect(screen.getByRole('button', { name: 'Twist planter' })).toBeTruthy()
  })

  it('confirms reset and restores all four designs after filtering the library', async () => {
    await start()
    tap('Library')
    fireEvent.click(screen.getByRole('radio', { name: 'Printed' }))
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    tap('Settings')
    tap('Reset sample designs')
    await screen.findByText('Sample designs reset.')
    tap('Library')
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(4))
    expect(requests).toEqual([])
    expect(localStorage.length).toBe(0)
  })

  it('leaves a labelled demo without a trace and can pair a real computer afterwards', async () => {
    await start()
    await screen.findByText('Demo · Resets on exit', { exact: false })
    tap('Settings')
    expect(screen.queryByText(/Paired Mac|Sample computer|Forget/)).toBeNull()
    tap('Leave demo')
    await screen.findByText('Pair your Mac')
    await new Promise((resolve) => setTimeout(resolve, 0))

    // Only the launch's read of the pairing reached Rust, and nothing reached the network or storage.
    expect(invoke.mock.calls.map(([command]) => command)).toEqual(['paired_computer'])
    expect(requests).toEqual([])
    expect(localStorage.length).toBe(0)

    // A real pairing after it runs on the phone again.
    network((url) => (url === 'm3dremote://localhost/api/v1/chats' ? Response.json(realChats) : new Response('Not found', { status: 404 })))
    fireEvent.click(screen.getByText('Pair your Mac'))
    qrText.value = 'https://studio.tail1234.ts.net:47380/pair?code=abc'
    fireEvent.change(screen.getByTestId('picture-input'), { target: { files: [new File(['png'], 'code.png', { type: 'image/png' })] } })
    await screen.findByRole('heading', { name: 'Designs' })
    expect(screen.queryByText(/^Mac (connected|offline)/)).toBeNull()
    await screen.findByRole('button', { name: 'Desk cable clip' })
    expect(screen.queryByText('Leave demo')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect(screen.getByText(computer.name)).toBeTruthy()
    expect(invoke.mock.calls.map(([command]) => command)).toContain('link_watch')
    expect(requests).toContain('m3dremote://localhost/api/v1/chats')
    // It walks the whole demo, which takes over 5 seconds on a loaded machine.
  }, 30_000)

  it('reads the policy locally and leaves sample settings behind when pairing a Mac', async () => {
    await start()
    tap('Settings')
    expect(screen.getByText('The demo sends nothing')).toBeTruthy()
    tap('Privacy')
    expect(screen.getByText('Nothing leaves the demo')).toBeTruthy()
    expect(screen.queryByRole('switch')).toBeNull()
    tap('Read privacy policy')
    const words = (text: string) => text.replace(/\s+/g, ' ').trim()
    const policy = privacy.split('</h1>')[1].split('</main>')[0]
    const paragraphs = Array.from(policy.matchAll(/<(?:h2|p)>([\s\S]*?)<\/(?:h2|p)>/g), (match) => words(match[1]))
    expect(Array.from(screen.getByRole('article').children, (el) => words(el.textContent!))).toEqual(paragraphs)
    expect(screen.queryByRole('button', { name: 'Open the policy online' })).toBeNull()
    tap('Back')
    tap('Back')
    tap('Appearance')
    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    tap('Back')
    tap('Pair your Mac')
    await screen.findByText('Show the pairing code')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(screen.queryByText('Leave demo')).toBeNull()
    expect(requests).toEqual([])
    expect(invoke.mock.calls.map(([command]) => command)).toEqual(['paired_computer'])
    expect(localStorage.length).toBe(0)
  })
})

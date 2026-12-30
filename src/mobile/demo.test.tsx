// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import type Viewer from '../studio/ModelView'

const { qrText, viewer } = vi.hoisted(() => ({
  viewer: { loads: [] as string[], full: false, fails: false },
  qrText: { value: null as string | null },
}))
vi.mock('@tauri-apps/api/core', async () => (await import('./computerMock')).tauriCore())
// jsdom has no WebGL, so the viewer only records the address it was given. On request it shows its tools, or fails to draw.
vi.mock('../studio/ModelView', async () => {
  const { useEffect } = await import('react')
  return {
    default: function ModelView({ url, mobile }: ComponentProps<typeof Viewer>) {
      useEffect(() => void viewer.loads.push(url), [url])
      const still = () => {}
      return (
        <div data-testid="model-view">
          {viewer.full && mobile?.tools({ line: '', square: undefined, parts: [], part: null, select: still, angle: 'Turn', turn: still, zoomIn: still, zoomOut: still })}
          {viewer.fails && mobile?.panel?.('failed')}
        </div>
      )
    },
  }
})
vi.mock('@tauri-apps/plugin-barcode-scanner', () => ({ Format: { QRCode: 'QR_CODE' } }))
vi.mock('./qr', () => ({ readQrPicture: async () => qrText.value }))
vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
Element.prototype.scrollIntoView = () => {}
HTMLDialogElement.prototype.showModal = function () { this.open = true }

import { answerWithDrafts, computer, invoke, stream } from './computerMock'
import { DEMO_REPLY, demoDevice } from './demo'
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

// The sample models are made once and kept. Made here, they are not on the first test's time.
beforeAll(() => void demoDevice())

afterEach(async () => {
  cleanup()
  await new Promise((resolve) => setTimeout(resolve, 0))
  invoke.mockReset()
  requests.length = 0
  viewer.loads.length = 0
  viewer.full = viewer.fails = false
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

  it('names no Mac while the sample designs load', async () => {
    network(() => new Response('Not found', { status: 404 }))
    answerWithDrafts({ paired_computer: null })
    render(<MobileApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'Try a demo' }))
    expect(screen.queryAllByText('Loading designs from your Mac')).toEqual([])
    expect(screen.queryAllByText('Loading the sample designs')).not.toEqual([])
    expect(await screen.findByRole('button', { name: 'Twist planter' })).toBeTruthy()
  })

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
  ])('opens %s with its model and steps, with a reply box and no sharing', async (name, answer, file) => {
    await start()
    fireEvent.click(await screen.findByRole('button', { name }))
    await screen.findByText(new RegExp(answer, 'i'), { selector: '.msg-agent p' })
    await waitFor(() => expect(viewer.loads[viewer.loads.length - 1]?.endsWith('#/' + file)).toBe(true))
    expect(screen.queryByRole('button', { name: /Share|Stop|Mark as printed/i })).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Ask for a change' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add photo' })).toBeTruthy()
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
    expect(screen.getByRole('button', { name: 'Leave demo' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Designs' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Twist planter' }))
    expect(screen.queryByRole('navigation')).toBeNull()

    // A chat, its model, and a send that the sample computer answers.
    await screen.findByText(/drain hole/)
    await waitFor(() => expect(viewer.loads[viewer.loads.length - 1]).toMatch(/^data:model\/3mf;base64,.*#\/planter\.3mf$/))
    fireEvent.change(screen.getByLabelText('Ask for a change'), { target: { value: 'Make it thicker' } })
    const send = () => screen.getByRole('button', { name: 'Send reply' }) as HTMLButtonElement
    await waitFor(() => expect(send().disabled).toBe(false))
    fireEvent.click(send())
    await screen.findByText(DEMO_REPLY)
    expect(screen.getByText('Make it thicker')).toBeTruthy()
    expect(screen.getByText('Demo · Resets on exit', { exact: false })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Leave demo' }))
    // Straight back in: a new demo starts from the sample, with none of the last one's message.
    fireEvent.click(await screen.findByRole('button', { name: 'Try a demo' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Twist planter' }))
    await screen.findByText(/drain hole/)
    expect(screen.queryByText(DEMO_REPLY)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Leave demo' }))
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
    expect(screen.getByText('The sample designs and any replies you write reset when the demo closes. Your Mac and your real chats stay separate.')).toBeTruthy()
    expect(screen.getByText('After you pair a Mac, we ask once if you want to share it. It stays off unless you say yes.')).toBeTruthy()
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

  it('sends a photo locally and drops the reply on reset', async () => {
    await start()
    tap('Ripple bowl')
    fireEvent.change(await screen.findByLabelText('Choose photo'), { target: { files: [new File(['png'], 'keys.png', { type: 'image/png' })] } })
    await screen.findByText('1 photo attached')
    expect(screen.queryByText(/goes to your Mac/)).toBeNull()
    tap('Send reply')
    await screen.findByText(DEMO_REPLY)
    expect(screen.getByText('keys.png')).toBeTruthy()
    tap('Designs')
    tap('Settings')
    tap('Reset sample designs')
    fireEvent.click(await screen.findByRole('button', { name: 'Ripple bowl' }))
    await screen.findByText(/flat foot/)
    expect(screen.queryByText('keys.png')).toBeNull()
    expect(screen.queryByText(DEMO_REPLY)).toBeNull()
    expect(requests).toEqual([])
    expect(invoke.mock.calls.map(([command]) => command)).toEqual(['paired_computer'])
  })

  it('drops a photo still being read when the samples reset', async () => {
    const read = FileReader.prototype.readAsDataURL
    let finish = () => {}
    const slow = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader, file) {
      finish = () => read.call(this, file)
    })
    try {
      await start()
      tap('Ripple bowl')
      fireEvent.change(await screen.findByLabelText('Choose photo'), { target: { files: [new File(['png'], 'keys.png', { type: 'image/png' })] } })
      await waitFor(() => expect(slow).toHaveBeenCalled())
      tap('Designs')
      tap('Settings')
      tap('Reset sample designs')
      await screen.findByText('Sample designs reset.')
      finish()
      await new Promise((resolve) => setTimeout(resolve, 50))
      tap('Ripple bowl')
      await screen.findByText(/flat foot/)
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(screen.queryByText('1 photo attached')).toBeNull()
    } finally {
      slow.mockRestore()
    }
  })

  it('says why the sample that stays at work takes no reply', async () => {
    await start()
    tap('Bud vase')
    expect(await screen.findByText('This sample stays at work, so it takes no reply. The other three do.')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Send reply' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByText(/your Mac works/)).toBeNull()
  })

  it('asks for no change in the full view of the sample that stays at work', async () => {
    viewer.full = true
    await start()
    tap('Bud vase')
    fireEvent.click(await screen.findByRole('button', { name: 'View model' }))
    expect(screen.getByRole('button', { name: 'Reset view' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Ask for a change' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'What should change?' })).toBeNull()
    tap('Close')
    tap('Designs')
    tap('Ripple bowl')
    fireEvent.click(await screen.findByRole('button', { name: 'View model' }))
    expect(screen.getByRole('button', { name: 'What should change?' })).toBeTruthy()
  })

  it('keeps the way out, and names no Mac, where a model cannot be drawn', async () => {
    viewer.fails = true
    await start()
    tap('Twist planter')
    fireEvent.click(await screen.findByRole('button', { name: 'View model' }))
    const problem = within(await screen.findByRole('dialog', { name: 'Model preview' }))
    expect(problem.getByText('Can’t open the model')).toBeTruthy()
    expect(problem.queryByText(/your Mac/)).toBeNull()
    fireEvent.click(problem.getByRole('button', { name: 'Leave demo' }))
    expect(await screen.findByRole('button', { name: 'Pair your Mac' })).toBeTruthy()
  })

  it('answers a print request without making a file or replacing the model', async () => {
    await start()
    tap('Pencil cup')
    fireEvent.click(await screen.findByRole('button', { name: 'Make the print file' }))
    await screen.findByText(/demo.*no agent ran.*unchanged/i)
    expect(screen.getByText('Make the print file.')).toBeTruthy()
    tap('View files')
    expect(screen.getByRole('dialog').textContent).not.toMatch(/\.3mf/)
    expect(viewer.loads.map((url) => url.split('#').pop())).toEqual(['/bracket.stl', '/cup.stl'])
  })

  it('keeps the helper choice for this sample design', async () => {
    await start()
    tap('Twist planter')
    await screen.findByText(/drain hole/)
    tap('Design menu')
    tap('Who does the work')
    expect(screen.getByRole('dialog').textContent).toContain('Demo · Resets on exit')
    fireEvent.click(screen.getByRole('switch', { name: 'Helper' }))
    tap('Save')
    tap('Designs')
    tap('Twist planter')
    await screen.findByText(/drain hole/)
    tap('Design menu')
    tap('Who does the work')
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false')
    expect(requests).toEqual([])
  })

  it('keeps the name of a photo sent with no words', async () => {
    const demo = demoDevice()
    const chat = '/api/v1/chats/cup'
    await demo.request(`${chat}/draft`, { method: 'PUT', body: JSON.stringify({ text: '', pictures: [{ name: 'desk.jpg', data: 'AA==' }] }) })
    await demo.request(`${chat}/send`, { method: 'POST', body: JSON.stringify({ rev: 1 }) })
    const settled = await demo.request(`${chat}/sends/1/settle`, { method: 'POST' })
    expect(await settled.json()).toEqual({ accepted: true })
    const view = (await (await demo.request(chat)).json()) as { entries: { kind: string; images?: string[] }[] }
    expect(view.entries.filter((entry) => entry.kind === 'user').pop()?.images).toEqual(['desk.jpg'])
  })
})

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
  it('shows every screen on sample chats with no request or Rust write, starts fresh each time, leaves no trace, and a real pairing works after it', async () => {
    network(() => new Response('Not found', { status: 404 }))
    answerWithDrafts({ paired_computer: null, pair: computer })
    render(<MobileApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'Try a demo' }))

    // The banner stays on Designs and Settings.
    await screen.findByText('Demo with sample chats. Nothing here reaches a computer.', { exact: false })
    expect(screen.getByRole('heading', { name: 'Designs' })).toBeTruthy()
    await screen.findByText('Printed · you marked it')
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect(screen.queryByText(/Paired Mac|Sample computer|Forget/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Leave demo' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Designs' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Shelf bracket' }))
    expect(screen.queryByRole('navigation')).toBeNull()

    // A chat, its model, and a send that the sample computer answers.
    await screen.findByText('The bracket is ready. Open the model to turn it around.')
    await waitFor(() => expect(viewer.loads[viewer.loads.length - 1]).toMatch(/^data:model\/stl;base64,.*#\/bracket\.stl$/))
    fireEvent.change(screen.getByLabelText('Ask for a change'), { target: { value: 'Make it thicker' } })
    const send = () => screen.getByRole('button', { name: 'Send reply' }) as HTMLButtonElement
    await waitFor(() => expect(send().disabled).toBe(false))
    fireEvent.click(send())
    await screen.findByText(DEMO_REPLY)
    expect(screen.getByText('Make it thicker')).toBeTruthy()
    expect(screen.getByText('Demo with sample chats. Nothing here reaches a computer.', { exact: false })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Leave demo' }))
    // Straight back in: a new demo starts from the sample, with none of the last one's message.
    fireEvent.click(await screen.findByRole('button', { name: 'Try a demo' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Shelf bracket' }))
    await screen.findByText('The bracket is ready. Open the model to turn it around.')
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
    network(() => new Response('Not found', { status: 404 }))
    answerWithDrafts({ paired_computer: null })
    render(<MobileApp />)
    const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
    fireEvent.click(await screen.findByRole('button', { name: 'Try a demo' }))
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

  it('keeps the name of a photo sent with no words', async () => {
    const demo = demoDevice()
    const chat = '/api/v1/chats/desk-hook'
    await demo.request(`${chat}/draft`, { method: 'PUT', body: JSON.stringify({ text: '', pictures: [{ name: 'desk.jpg', data: 'AA==' }] }) })
    await demo.request(`${chat}/send`, { method: 'POST', body: JSON.stringify({ rev: 1 }) })
    const view = (await (await demo.request(chat)).json()) as { entries: { kind: string; images?: string[] }[] }
    expect(view.entries.filter((entry) => entry.kind === 'user').pop()?.images).toEqual(['desk.jpg'])
  })
})

// @vitest-environment jsdom
import './dialogMock'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

vi.mock('@tauri-apps/api/core', async () => (await import('./sidecarMock')).tauriCore())
vi.mock('@tauri-apps/api/event', async () => (await import('./sidecarMock')).tauriEvent())
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: () => Promise.resolve() }))
vi.mock('@tauri-apps/api/webview', async () => (await import('./sidecarMock')).tauriWebview())

import type { Need } from '../../sidecar/src/protocol'
import { emit, mockSidecar, projectB, resetSidecar, sidecarCalls } from './sidecarMock'
import StudioApp from './StudioApp'

Element.prototype.scrollIntoView = vi.fn()

afterEach(() => {
  cleanup()
  resetSidecar()
})

const FIX = 'Blender not found. Install Blender 4.2 or newer from blender.org, then check again.'
const missing: Need = { kind: 'blender', fix: FIX }
/** A sidecar whose machine has no Blender while `blenderMissing` says so. Only the Blender engine's check finds it. */
const blenderCheck = (blenderMissing: () => boolean) => ({
  'setup.check': (params: Record<string, unknown>) => Promise.resolve(params.engine === 'blender' && blenderMissing() ? [missing] : []),
})

const prompt = () => screen.getByTestId('prompt') as HTMLTextAreaElement
const send = () => screen.getByTestId('send') as HTMLButtonElement
const engine = (name: string) => within(screen.getByTestId('engine-switch')).getByRole('radio', { name: new RegExp(`^${name}`) })

describe('the Engine switch', () => {
  it('locks the prompt box with the one fix line while Blender is picked and missing, and Manifold unlocks it', async () => {
    mockSidecar(blenderCheck(() => true))
    render(<StudioApp />)
    fireEvent.click(screen.getByRole('button', { name: 'New design' }))
    fireEvent.click(screen.getByRole('button', { name: 'Build options' }))
    await waitFor(() => expect(screen.getByTestId('engine-hint').textContent).toBe('Manifold: precise fit parts'))
    expect(engine('Manifold').getAttribute('aria-checked')).toBe('true')
    fireEvent.change(prompt(), { target: { value: 'A vase' } })
    await waitFor(() => expect(send().disabled).toBe(false))
    // The Blender choice carries its mark before it is picked.
    await waitFor(() => expect(within(engine('Blender')).getByLabelText('needs setup')).toBeTruthy())

    fireEvent.click(engine('Blender'))
    await waitFor(() => expect(screen.getByTestId('engine-hint').textContent).toContain(FIX))
    expect(prompt().placeholder).toBe(FIX)
    expect(send().disabled).toBe(true)
    // The engine's need asks for no setup: picking the other engine is a fix too.
    expect(screen.queryByTestId('setup-needed')).toBeNull()

    fireEvent.click(engine('Manifold'))
    await waitFor(() => expect(send().disabled).toBe(false))
    expect(screen.getByTestId('engine-hint').textContent).toBe('Manifold: precise fit parts')
  }, 20_000)

  it('starts a chat on the picked engine, which the chat then shows locked', async () => {
    mockSidecar(blenderCheck(() => false))
    render(<StudioApp />)
    fireEvent.click(screen.getByRole('button', { name: 'New design' }))
    fireEvent.click(screen.getByRole('button', { name: 'Build options' }))
    await screen.findByTestId('engine-switch')
    fireEvent.click(engine('Blender'))
    await waitFor(() => expect(screen.getByTestId('engine-hint').textContent).toBe('Blender: organic shapes'))
    fireEvent.change(prompt(), { target: { value: 'A vase' } })
    await waitFor(() => expect(send().disabled).toBe(false))
    fireEvent.click(send())
    await waitFor(() => expect(sidecarCalls('chat.send')).toHaveLength(1))
    expect(sidecarCalls('chat.send')[0]).toMatchObject({ key: 'new', engine: 'blender' })
    await waitFor(() => expect(screen.getByTestId('engine-fixed').textContent).toBe('Blender'))
    expect(screen.queryByTestId('engine-switch')).toBeNull()
    expect(screen.queryByTestId('engine-hint')).toBeNull()
  }, 10_000)

  it('keeps Start off while a new Blender check runs, instead of trusting the last answer', async () => {
    // Blender checks answer until `hang` is set. From then on they never answer, as a slow check after Blender was removed.
    let hang = false
    let hung = 0
    mockSidecar({
      'setup.check': (params) => {
        if (params.engine !== 'blender' || !hang) return Promise.resolve([])
        hung++
        return new Promise(() => {})
      },
    })
    render(<StudioApp />)
    fireEvent.click(screen.getByRole('button', { name: 'New design' }))
    fireEvent.click(screen.getByRole('button', { name: 'Build options' }))
    await screen.findByTestId('engine-switch')
    fireEvent.change(prompt(), { target: { value: 'A vase' } })
    fireEvent.click(engine('Blender'))
    await waitFor(() => expect(send().disabled).toBe(false))
    hang = true
    fireEvent.click(engine('Manifold'))
    fireEvent.click(engine('Blender'))
    await waitFor(() => expect(hung).toBeGreaterThan(0))
    expect(send().disabled).toBe(true)
  })

  it('unlocks the same draft once Check again finds Blender, without another pick', async () => {
    let missing = true
    mockSidecar(blenderCheck(() => missing))
    render(<StudioApp />)
    fireEvent.click(screen.getByRole('button', { name: 'New design' }))
    fireEvent.click(screen.getByRole('button', { name: 'Build options' }))
    await screen.findByTestId('engine-switch')
    fireEvent.change(prompt(), { target: { value: 'A vase' } })
    fireEvent.click(engine('Blender'))
    await waitFor(() => expect(screen.getByTestId('engine-hint').textContent).toContain(FIX))
    expect(send().disabled).toBe(true)
    missing = false
    fireEvent.click(screen.getByTestId('engine-check'))
    await waitFor(() => expect(send().disabled).toBe(false))
    expect(screen.getByTestId('engine-hint').textContent).toBe('Blender: organic shapes')
  })

  it('keeps the fix line and Check again when a recheck fails, with Start still off', async () => {
    let fail = false
    mockSidecar({
      'setup.check': (params) => (params.engine !== 'blender' ? Promise.resolve([]) : fail ? Promise.reject(new Error('the sidecar restarted')) : Promise.resolve([missing])),
    })
    render(<StudioApp />)
    fireEvent.click(screen.getByRole('button', { name: 'New design' }))
    fireEvent.click(screen.getByRole('button', { name: 'Build options' }))
    await screen.findByTestId('engine-switch')
    fireEvent.change(prompt(), { target: { value: 'A vase' } })
    fireEvent.click(engine('Blender'))
    await waitFor(() => expect(screen.getByTestId('engine-hint').textContent).toContain(FIX))
    fail = true
    fireEvent.click(screen.getByTestId('engine-check'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('the sidecar restarted'))
    expect(screen.getByTestId('engine-hint').textContent).toContain(FIX)
    expect(screen.getByTestId('engine-check')).toBeTruthy()
    expect(send().disabled).toBe(true)
  })

  it('offers Check again when the first Blender check fails, and keeps Start off until a check answers', async () => {
    let fail = true
    mockSidecar({
      'setup.check': (params) => (params.engine !== 'blender' ? Promise.resolve([]) : fail ? Promise.reject(new Error('the sidecar restarted')) : Promise.resolve([])),
    })
    render(<StudioApp />)
    fireEvent.click(screen.getByRole('button', { name: 'New design' }))
    fireEvent.click(screen.getByRole('button', { name: 'Build options' }))
    await screen.findByTestId('engine-switch')
    fireEvent.change(prompt(), { target: { value: 'A vase' } })
    fireEvent.click(engine('Blender'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('the sidecar restarted'))
    await waitFor(() => expect(screen.getByTestId('engine-check')).toBeTruthy())
    expect(send().disabled).toBe(true)
    fail = false
    fireEvent.click(screen.getByTestId('engine-check'))
    await waitFor(() => expect(send().disabled).toBe(false))
    expect(screen.getByTestId('engine-hint').textContent).toBe('Blender: organic shapes')
  })

  it('shows a chat from before engines as Manifold, locked', async () => {
    mockSidecar(blenderCheck(() => true), [projectB])
    render(<StudioApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'All designs' }))
    fireEvent.click(await within(screen.getByRole('region', { name: 'Designs' })).findByText(projectB.title))
    await waitFor(() => expect(screen.getByTestId('engine-fixed').textContent).toBe('Manifold'))
  })
  it("follows the open chat's engine when a send changes it, as a start screen retry on another engine does", async () => {
    mockSidecar(blenderCheck(() => false), [projectB])
    render(<StudioApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'All designs' }))
    fireEvent.click(await within(screen.getByRole('region', { name: 'Designs' })).findByText(projectB.title))
    await waitFor(() => expect(screen.getByTestId('engine-fixed').textContent).toBe('Manifold'))
    emit({ type: 'project', project: { ...projectB, engine: 'blender', roles: projectB.roles + 1 } })
    await waitFor(() => expect(screen.getByTestId('engine-fixed').textContent).toBe('Blender'))
    // A late update from before that send keeps the newer engine.
    emit({ type: 'project', project: projectB })
    await new Promise((done) => setTimeout(done, 50))
    expect(screen.getByTestId('engine-fixed').textContent).toBe('Blender')
  })
})

// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const invokeMock = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }))
const listeners = new Map<string, (event: { payload: unknown }) => void>()
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, handler: (event: { payload: unknown }) => void) => {
    listeners.set(name, handler)
    return () => listeners.delete(name)
  }),
}))

import type { UpdateCheck } from '../studio/api'

/** A launch: the update store and its banner, loaded fresh as the app loads them, so nothing a test did before stays. */
async function launch() {
  vi.resetModules()
  const { UpdateBanner } = await import('../update/UpdateBanner')
  return { UpdateBanner, ...(await import('../update/store')) }
}

const NEWER: UpdateCheck = {
  status: 'available',
  packageId: 1,
  currentVersion: '0.2.1',
  version: '0.3.0',
  notes: 'Auto-update arrives.',
  date: '2026-11-01T12:00:00Z',
}
const CURRENT: UpdateCheck = { status: 'upToDate', currentVersion: '0.2.1' }

function feed(check: UpdateCheck | Error, install: () => Promise<unknown> = async () => undefined) {
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd === 'update_check') {
      if (check instanceof Error) throw check.message
      return check
    }
    if (cmd === 'update_install') return install()
    throw new Error(`unexpected ${cmd}`)
  })
}

function emit(name: string, payload: unknown) {
  const handler = listeners.get(name)
  if (!handler) throw new Error(`nothing listens for ${name}`)
  act(() => handler({ payload }))
}

const installCalls = () => invokeMock.mock.calls.filter(([cmd]) => cmd === 'update_install')

describe('updates', () => {
  beforeEach(() => {
    invokeMock.mockReset()
  })
  afterEach(cleanup)

  it('offers a newer version at launch with its notes, Update now, and Later', async () => {
    const { UpdateBanner, checkForUpdatesAtLaunch } = await launch()
    feed(NEWER)
    render(<UpdateBanner />)
    await act(() => checkForUpdatesAtLaunch())
    expect(screen.getByTestId('update-version').textContent).toBe('Materialize 3D 0.3.0 is available.')
    expect(screen.getByTestId('update-notes').textContent).toBe('Auto-update arrives.')
    expect(screen.getByTestId('update-now')).toBeTruthy()
    expect(screen.getByTestId('update-later')).toBeTruthy()
    expect(installCalls()).toHaveLength(0)
  })

  it('shows nothing when the running version is the latest', async () => {
    const { UpdateBanner, checkForUpdatesAtLaunch } = await launch()
    feed(CURRENT)
    render(<UpdateBanner />)
    await act(() => checkForUpdatesAtLaunch())
    expect(screen.queryByTestId('update-banner')).toBeNull()
  })

  it('Later installs nothing and the next launch asks again', async () => {
    const { UpdateBanner, checkForUpdatesAtLaunch } = await launch()
    feed(NEWER)
    render(<UpdateBanner />)
    await act(() => checkForUpdatesAtLaunch())
    fireEvent.click(screen.getByTestId('update-later'))
    expect(screen.queryByTestId('update-banner')).toBeNull()
    await act(() => checkForUpdatesAtLaunch())
    expect(screen.queryByTestId('update-banner')).toBeNull()
    expect(installCalls()).toHaveLength(0)

    cleanup()
    const next = await launch()
    render(<next.UpdateBanner />)
    await act(() => next.checkForUpdatesAtLaunch())
    expect(screen.getByTestId('update-version').textContent).toContain('0.3.0')
  })

  it('Update now installs exactly the offered version', async () => {
    const { UpdateBanner, checkForUpdatesAtLaunch } = await launch()
    feed(NEWER, () => new Promise(() => {}))
    render(<UpdateBanner />)
    await act(() => checkForUpdatesAtLaunch())
    fireEvent.click(screen.getByTestId('update-now'))
    await waitFor(() => expect(screen.getByTestId('update-now').textContent).toBe('Updating…'))
    fireEvent.click(screen.getByTestId('update-now'))
    expect(installCalls()).toEqual([['update_install', { version: '0.3.0', packageId: 1 }]])
  })

  it('Update now says it waits for running builds', async () => {
    const { UpdateBanner, checkForUpdatesAtLaunch, useUpdateEvents } = await launch()
    feed(NEWER, () => new Promise(() => {}))
    function UpdateEvents() {
      useUpdateEvents()
      return null
    }
    render(
      <>
        <UpdateEvents />
        <UpdateBanner />
      </>,
    )
    await act(() => checkForUpdatesAtLaunch())
    fireEvent.click(screen.getByTestId('update-now'))
    await waitFor(() => expect(listeners.has('update:waiting')).toBe(true))

    emit('update:waiting', 2)
    const waiting = 'Waiting for 2 builds to finish. Then the update installs and the app restarts.'
    expect(screen.getByTestId('update-progress').textContent).toBe(waiting)
    emit('update:waiting', 1)
    expect(screen.getByTestId('update-progress').textContent).toBe('Waiting for 1 build to finish. Then the update installs and the app restarts.')

    emit('update:waiting', 0)
    expect(screen.getByTestId('update-progress').textContent).not.toContain('Waiting')
  })

  it('a background result that supersedes a clicked version gives the next click the new offer', async () => {
    const { UpdateBanner, checkForUpdates, checkForUpdatesAtLaunch } = await launch()
    feed(NEWER)
    render(<UpdateBanner />)
    await act(() => checkForUpdatesAtLaunch())
    let answer!: () => void
    let rejectOld!: () => void
    invokeMock.mockImplementation((cmd) => cmd === 'update_check'
      ? new Promise((resolve) => { answer = () => resolve({ ...NEWER, version: '0.4.0', packageId: 2 }) })
      : new Promise((_, reject) => { rejectOld = () => reject('This update changed. Check for updates again.') }))
    const checking = checkForUpdates('background')
    fireEvent.click(screen.getByTestId('update-now'))
    await act(async () => {
      answer()
      await checking
      rejectOld()
    })
    expect(installCalls()).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: /Update now|Try again/ }))
    expect(installCalls()[1][1]).toEqual({ version: '0.4.0', packageId: 2 })
  })

  it('ignores late progress from a package replaced during prefetch', async () => {
    const { UpdateBanner, checkForUpdates, useUpdateEvents } = await launch()
    function App() {
      useUpdateEvents()
      return <UpdateBanner />
    }
    render(<App />)
    feed(NEWER)
    await act(() => checkForUpdates())
    feed({ ...NEWER, packageId: 2 }, () => new Promise(() => {}))
    await act(() => checkForUpdates())
    fireEvent.click(screen.getByTestId('update-now'))
    emit('update:progress', { packageId: 2, downloaded: 3000000, total: 9000000 })
    emit('update:progress', { packageId: 1, downloaded: 7000000, total: 8000000 })
    expect(screen.getByTestId('update-progress').textContent).toContain('3 of 9 MB')
    expect(installCalls()).toEqual([['update_install', { version: NEWER.version, packageId: 2 }]])
  })

  it('a click during download shows the bytes already received and waits for the build without another install', async () => {
    const { UpdateBanner, checkForUpdatesAtLaunch, useUpdateEvents } = await launch()
    feed(NEWER, () => new Promise(() => {}))
    function App() {
      useUpdateEvents()
      return <UpdateBanner />
    }
    render(<App />)
    await act(() => checkForUpdatesAtLaunch())
    emit('update:progress', { packageId: 1, downloaded: 2000000, total: 3000000 })
    expect(installCalls()).toHaveLength(0)
    fireEvent.click(screen.getByTestId('update-now'))
    fireEvent.click(screen.getByTestId('update-now'))
    expect(screen.getByTestId('update-progress').textContent).toContain('2 of 3 MB')
    emit('update:waiting', 1)
    expect(screen.getByTestId('update-progress').textContent).toContain('Waiting for 1 build')
    expect(installCalls()).toHaveLength(1)
  })

  it('a failed install shows the error, keeps the app running, and can be retried', async () => {
    const { UpdateBanner, checkForUpdatesAtLaunch } = await launch()
    feed(NEWER, async () => {
      throw 'Materialize 3D could not verify the update. Check your connection and try again.'
    })
    render(<UpdateBanner />)
    await act(() => checkForUpdatesAtLaunch())
    fireEvent.click(screen.getByTestId('update-now'))
    await waitFor(() => expect(screen.getByTestId('update-error').textContent).toContain('could not verify'))
    expect(screen.getByRole('alert').textContent).toContain('0.3.0 did not install')
    expect(screen.getByRole('alert').textContent).toContain('The current version keeps running.')
    fireEvent.click(screen.getByText('Try again'))
    await waitFor(() => expect(installCalls()).toHaveLength(2))
  })

  it('a failed background check stays quiet and the next scheduled check finds an update', async () => {
    const { UpdateBanner, checkForUpdatesAtLaunch, checkForUpdates } = await launch()
    feed(new Error('Could not check for updates: error sending request'))
    render(<UpdateBanner />)
    await act(() => checkForUpdatesAtLaunch())
    expect(screen.queryByTestId('update-banner')).toBeNull()
    feed(NEWER)
    await act(() => checkForUpdates('background'))
    expect(screen.getByTestId('update-version').textContent).toContain('0.3.0')
  })

  it('a failed recheck reports a check failure, not a failed install', async () => {
    const { UpdateBanner, checkForUpdates, checkForUpdatesAtLaunch } = await launch()
    feed(NEWER)
    render(<UpdateBanner />)
    await act(() => checkForUpdatesAtLaunch())
    feed(new Error('Could not check for updates: timed out'))
    await act(() => checkForUpdates())
    expect(screen.getByRole('alert').textContent).toContain('Could not check for updates.')
    expect(screen.getByRole('alert').textContent).not.toContain('did not install')
    expect(screen.getByTestId('update-error').textContent).toBe('Could not check for updates. Check your connection and try again.')
    fireEvent.click(screen.getByText('Dismiss'))
    expect(screen.queryByTestId('update-banner')).toBeNull()
    expect(installCalls()).toHaveLength(0)
  })

  it('checks once when asked twice at the same time', async () => {
    const { checkForUpdates, checkForUpdatesAtLaunch } = await launch()
    feed(CURRENT)
    await Promise.all([checkForUpdates(), checkForUpdates(), checkForUpdatesAtLaunch()])
    expect(invokeMock.mock.calls.filter(([cmd]) => cmd === 'update_check')).toHaveLength(1)
  })
})

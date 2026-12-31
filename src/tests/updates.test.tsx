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
  const { UpdateBanner, UpdateSettings } = await import('../update/UpdateBanner')
  return { UpdateBanner, UpdateSettings, ...(await import('../update/store')) }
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

  it('Settings shows only measured download progress and installs the prepared package even after Later', async () => {
    const { UpdateSettings, useUpdateEvents } = await launch()
    let complete!: (check: UpdateCheck) => void
    invokeMock.mockReturnValueOnce(new Promise<UpdateCheck>((resolve) => { complete = resolve }))
    function Settings() {
      useUpdateEvents()
      return <UpdateSettings />
    }
    render(<Settings />)
    const status = screen.getByRole('status')
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }))
    expect(status.textContent).toBe('Checking for updates')
    expect(screen.getByRole('progressbar', { name: 'Checking for updates' }).hasAttribute('aria-valuenow')).toBe(false)
    emit('update:progress', { downloaded: 512, total: null })
    expect(status.textContent).toBe('Downloading')
    expect(screen.getByRole('progressbar').textContent).toContain('512 B')
    expect(screen.getByRole('progressbar').getAttribute('aria-valuetext')).toBe('512 B')
    expect(screen.getByRole('progressbar').hasAttribute('aria-valuenow')).toBe(false)
    emit('update:progress', { downloaded: 512, total: 2048 })
    expect(status.textContent).toBe('Downloading')
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('25')
    expect(screen.getByRole('progressbar').textContent).toContain('25%')
    await act(async () => complete(NEWER))
    expect(status.textContent).toContain('0.3.0 is available')
    fireEvent.click(screen.getByRole('button', { name: 'Later' }))
    expect(installCalls()).toHaveLength(0)
    feed(NEWER)
    fireEvent.click(screen.getByRole('button', { name: 'Update to 0.3.0' }))
    expect(installCalls()).toEqual([['update_install', { version: '0.3.0', packageId: 1 }]])
    expect(screen.getByRole('progressbar').hasAttribute('aria-valuenow')).toBe(false)
    expect(screen.getByRole('progressbar').hasAttribute('aria-valuetext')).toBe(false)
    expect(screen.getByTestId('update-notes').textContent).toBe(NEWER.notes)
    expect(status.textContent).toContain('Installing version 0.3.0')
    expect(status.textContent).not.toContain(NEWER.notes)
    emit('update:waiting', 2)
    expect(status.textContent).toContain('Waiting for 2 builds')
    emit('update:waiting', 0)
    expect(status.textContent).not.toContain('Waiting')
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

  it('a failed install shows the error, keeps the app running, and can be retried', async () => {
    const { UpdateBanner, checkForUpdatesAtLaunch } = await launch()
    feed(NEWER, async () => {
      throw 'The update did not download or its signature did not verify: signature mismatch'
    })
    render(<UpdateBanner />)
    await act(() => checkForUpdatesAtLaunch())
    fireEvent.click(screen.getByTestId('update-now'))
    await waitFor(() => expect(screen.getByTestId('update-error').textContent).toContain('signature mismatch'))
    expect(screen.getByRole('alert').textContent).toContain('0.3.0 did not install')
    expect(screen.getByRole('alert').textContent).toContain('The current version keeps running.')
    fireEvent.click(screen.getByText('Try again'))
    await waitFor(() => expect(installCalls()).toHaveLength(2))
  })

  it('a failed check shows the error and can be dismissed', async () => {
    const { UpdateBanner, checkForUpdatesAtLaunch } = await launch()
    feed(new Error('Could not check for updates: error sending request'))
    render(<UpdateBanner />)
    await act(() => checkForUpdatesAtLaunch())
    expect(screen.getByTestId('update-error').textContent).toBe('Could not check for updates: error sending request')
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    fireEvent.click(screen.getByText('Dismiss'))
    expect(screen.queryByTestId('update-banner')).toBeNull()
  })

  it('retries a dismissed check in Settings without installing anything', async () => {
    const { UpdateBanner, UpdateSettings, checkForUpdatesAtLaunch } = await launch()
    feed(new Error('offline'))
    const { rerender } = render(<UpdateBanner />)
    await act(() => checkForUpdatesAtLaunch())
    fireEvent.click(screen.getByText('Dismiss'))
    feed(CURRENT)
    rerender(<UpdateSettings />)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('You’re up to date')).toBeTruthy()
    expect(screen.queryByTestId('update-notes')).toBeNull()
    expect(installCalls()).toHaveLength(0)
  })

  it('keeps the last current version through failed timer and manual checks without claiming it is still current', async () => {
    const { UpdateSettings, checkForUpdatesAtLaunch, checkOnTimer } = await launch()
    feed(CURRENT)
    render(<UpdateSettings />)
    await act(() => checkForUpdatesAtLaunch())
    const checked = screen.getByText('Checked just now.').getAttribute('datetime')
    feed(new Error('offline'))
    await act(() => checkOnTimer())
    expect(screen.queryByText('You’re up to date')).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain('You have 0.2.1.')
    expect(screen.getByText('Last successful check just now.').getAttribute('datetime')).toBe(checked)
    feed(new Error('still offline'))
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText('still offline')
    expect(screen.getByText('Last successful check just now.').getAttribute('datetime')).toBe(checked)
    expect(screen.queryByRole('button', { name: /^Update to/ })).toBeNull()
  })

  it('dates the verified offer at check time and labels the last success after a failed recheck', async () => {
    const { UpdateSettings, checkForUpdatesAtLaunch } = await launch()
    feed(NEWER)
    render(<UpdateSettings />)
    const start = Date.now()
    await act(() => checkForUpdatesAtLaunch())
    const checked = screen.getByText('Checked just now.').getAttribute('datetime')!
    expect(Date.parse(checked)).toBeGreaterThanOrEqual(start)
    expect(Date.parse(checked)).toBeLessThanOrEqual(Date.now())
    feed(new Error('offline'))
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect((await screen.findByText('Last successful check just now.')).getAttribute('datetime')).toBe(checked)
  })

  it('keeps Later across failed and successful rechecks until the package changes', async () => {
    const { UpdateBanner, UpdateSettings, checkForUpdatesAtLaunch, checkForUpdates } = await launch()
    feed(NEWER)
    const { rerender } = render(<UpdateSettings />)
    await act(() => checkForUpdatesAtLaunch())
    fireEvent.click(screen.getByRole('button', { name: 'Later' }))
    feed(new Error('offline'))
    await act(() => checkForUpdates())
    expect(screen.getByRole('alert').textContent).toContain('offline')
    expect(screen.getByRole('button', { name: 'Update to 0.3.0' })).toBeTruthy()
    rerender(<UpdateBanner />)
    expect(screen.queryByTestId('update-banner')).toBeNull()
    feed(NEWER)
    await act(() => checkForUpdates())
    expect(screen.queryByTestId('update-banner')).toBeNull()
    feed({ ...NEWER, packageId: 2 })
    await act(() => checkForUpdates())
    expect(screen.getByTestId('update-now')).toBeTruthy()
  })

  it('Settings keeps the verified offer when offline and removes it when the feed withdraws it', async () => {
    const { UpdateSettings, checkForUpdatesAtLaunch } = await launch()
    feed(NEWER)
    render(<UpdateSettings />)
    await act(() => checkForUpdatesAtLaunch())
    feed(new Error('offline'))
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect((await screen.findByRole('alert')).textContent).toContain('offline')
    expect(screen.getByRole('button', { name: 'Update to 0.3.0' })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('You have 0.2.1.')
    expect(screen.getByTestId('update-notes').textContent).toBe(NEWER.notes)
    feed(CURRENT)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('You’re up to date')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Update to 0.3.0' })).toBeNull()
    expect(installCalls()).toHaveLength(0)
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
    expect(installCalls()).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Update to 0.3.0' }))
    expect(installCalls()).toEqual([['update_install', { version: '0.3.0', packageId: 1 }]])
  })

  it('installs only once the work that cannot start behind the gate has ended', async () => {
    const { UpdateBanner, checkForUpdatesAtLaunch, beforeInstall } = await launch()
    feed(NEWER)
    render(<UpdateBanner />)
    await act(() => checkForUpdatesAtLaunch())
    let end = () => {}
    const work = new Promise<undefined>((resolve) => (end = () => resolve(undefined)))
    const takeBack = beforeInstall(() => work)
    fireEvent.click(screen.getByTestId('update-now'))
    await act(async () => {})
    expect(installCalls()).toHaveLength(0)
    await act(async () => end())
    expect(installCalls()).toHaveLength(1)
    takeBack()
  })

  it('does not install, and says why, when that work could not be done', async () => {
    const { UpdateBanner, checkForUpdatesAtLaunch, beforeInstall } = await launch()
    feed(NEWER)
    render(<UpdateBanner />)
    await act(() => checkForUpdatesAtLaunch())
    const takeBack = beforeInstall(async () => 'Your last size change could not be built.')
    fireEvent.click(screen.getByTestId('update-now'))
    expect((await screen.findByTestId('update-error')).textContent).toBe('Your last size change could not be built.')
    expect(installCalls()).toHaveLength(0)
    takeBack()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(installCalls()).toHaveLength(1)
  })

  it('checks once when asked twice at the same time', async () => {
    const { checkForUpdates, checkForUpdatesAtLaunch } = await launch()
    feed(CURRENT)
    await Promise.all([checkForUpdates(), checkForUpdates(), checkForUpdatesAtLaunch()])
    expect(invokeMock.mock.calls.filter(([cmd]) => cmd === 'update_check')).toHaveLength(1)
  })
})

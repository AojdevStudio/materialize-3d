// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'

const { track, sent } = vi.hoisted(() => ({
  track: vi.fn(),
  /** Each chat outbox's call for a message the computer took, in the order the outboxes were made. */
  sent: [] as (() => void)[],
}))
vi.mock('@tauri-apps/api/core', async () => (await import('./computerMock')).tauriCore())
vi.mock('./usage', () => ({ analytics: { enabled: true, consent: () => 'granted', subscribe: () => () => {}, choose: () => {}, track } }))
// The outbox decides when the computer took a message. This test plays that part for two chats.
vi.mock('./outbox', async (load) => {
  const real = await load<typeof import('./outbox')>()
  class Sender extends real.Sender {
    constructor(...args: ConstructorParameters<typeof real.Sender>) {
      super(...args)
      sent.push(() => args[2]({ id: args[0] }))
    }
  }
  return { ...real, Sender }
})

import { answerWithDrafts, computer } from './computerMock'
import MobileApp from './MobileApp'
import { PairedComputer } from './paired'

afterEach(() => {
  cleanup()
  localStorage.clear()
  sent.length = 0
  track.mockReset()
})

it('sends one message_sent event for each message the computer took, even when two land in one render', async () => {
  const watch = vi.spyOn(PairedComputer.prototype, 'watch')
  try {
    answerWithDrafts({ paired_computer: computer })
    render(<MobileApp />)
    await screen.findByRole('heading', { name: 'Designs' })
    await vi.waitFor(() => expect(watch).toHaveBeenCalled())
    const paired = watch.mock.contexts[watch.mock.contexts.length - 1] as PairedComputer
    paired.sender('desk-clip')
    paired.sender('shelf-bracket')

    // Two chats' sends settle in the same task, as a reconnect can make them, so React draws them once.
    act(() => {
      for (const took of sent) took()
    })

    expect(track.mock.calls.filter(([event]) => event.name === 'feature_used')).toEqual([
      [{ name: 'feature_used', feature: 'message_sent' }],
      [{ name: 'feature_used', feature: 'message_sent' }],
    ])
  } finally {
    watch.mockRestore()
  }
}, 10_000)

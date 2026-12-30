// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/core', async () => (await import('./computerMock')).tauriCore())

import { answerWithDrafts, ASTRA, computer, computerWithRoles, device, invoke, kept, SOL, stream } from './computerMock'
import { PairedComputer } from './paired'

afterEach(() => {
  invoke.mockReset()
  stream.heard = null
  device.forgetFails = null
  device.forgetWaits = null
  kept.clear()
  localStorage.clear()
})

/** The paired computer with its link up, once the list read the link brings has let Send go. */
async function connected(forgot = () => {}, sent = () => {}) {
  answerWithDrafts({})
  const paired = new PairedComputer(computer, forgot, undefined, sent)
  paired.watch()
  stream.heard?.({ kind: 'connected' })
  await vi.waitFor(() => expect(paired.confirmed()).toBe(true))
  return paired
}

/** The pair the paired screen shows for the one chat. */
const shown = (paired: PairedComputer) => {
  const [chat] = paired.view().chats ?? []
  return { lead: chat.lead, helper: chat.helper }
}

/** Gives the write lane its turn, so a pick still waiting would reach the computer now. */
const laneTurn = () => new Promise((resolve) => setTimeout(resolve, 50))

describe('the paired computer', () => {
  it.each(['fails', 'succeeds', 'succeeds before the reply'])('reports an accepted start only if Forget fails (Forget %s)', async (outcome) => {
    const sent = vi.fn()
    const forgot = vi.fn()
    const project = { id: 'bracket', title: 'Shelf bracket', createdMs: 10, model: SOL, helper: null }
    let answer!: () => void
    let release!: () => void
    const send = vi.fn(() => new Promise<Response>((resolve) => { answer = () => resolve(Response.json({ project })) }))
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/new/draft')) return Response.json({ rev: 1 })
      if (url.endsWith('/new/send')) return send()
      return Response.json([])
    })
    const paired = await connected(forgot, sent)
    const sender = paired.sender('new')
    sender.link('connected')
    await vi.waitFor(() => expect(sender.outbox().kind).toBe('draft'))
    sender.write(project.title)
    const sending = sender.send(null)
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    device.forgetWaits = new Promise<void>((resolve) => { release = resolve })
    if (outcome === 'fails') device.forgetFails = 'Keychain locked'
    const forgetting = paired.forget()
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('forget'))
    if (outcome === 'succeeds before the reply') {
      release()
      await forgetting
      expect(forgot).toHaveBeenCalledOnce()
    }
    answer()
    await sending
    expect(sent).not.toHaveBeenCalled()
    expect(paired.view().created).toBeUndefined()
    if (outcome !== 'succeeds before the reply') {
      release()
      await forgetting
    }
    expect(send).toHaveBeenCalledOnce()
    if (outcome === 'fails') {
      expect(paired.view()).toMatchObject({ sends: 1, created: project.id, opening: { id: project.id } })
      expect(sent).toHaveBeenCalledOnce()
      expect(forgot).not.toHaveBeenCalled()
      await paired.forget()
      expect(paired.view().sends).toBe(1)
      expect(sent).toHaveBeenCalledOnce()
    } else {
      expect(paired.view().sends).toBe(0)
      expect(paired.view().opening).toBeUndefined()
      expect(sent).not.toHaveBeenCalled()
      expect(forgot).toHaveBeenCalledOnce()
    }
  })

  it('shows picks at once, holds Send while they go out, and ends on the pair the computer kept', async () => {
    const { saves } = computerWithRoles([], (change) => 'lead' in change)
    const paired = await connected()

    paired.pick('bracket', { lead: ASTRA })
    paired.pick('bracket', { helper: null })
    expect(shown(paired)).toEqual({ lead: ASTRA, helper: null })
    expect(paired.view().held).toBe(true)
    expect(paired.confirmed()).toBe(false)

    await vi.waitFor(() => expect(paired.confirmed()).toBe(true))
    expect(shown(paired)).toEqual({ lead: SOL, helper: null })
    expect(paired.view().error).toBe('GPT 6 Astra was retired by its provider.')
    expect(saves).toEqual([{ helper: null }])
  })

  it('sends a pick already going out when Forget starts, and none still waiting', async () => {
    const { log, answerNext } = computerWithRoles(['/chats/bracket/roles'])
    const forgot = vi.fn()
    const paired = await connected(forgot)

    paired.pick('bracket', { lead: ASTRA })
    await vi.waitFor(() => expect(log).toEqual(['PUT /chats/bracket/roles']))
    paired.pick('bracket', { helper: null })
    const forgetting = paired.forget()
    answerNext()
    await forgetting
    await laneTurn()

    expect(log).toEqual(['PUT /chats/bracket/roles'])
    expect(forgot).toHaveBeenCalledOnce()
  })

  it('sends no pick still waiting when Forget fails, and holds Send until the read after the lane drains', async () => {
    const { log, answerNext } = computerWithRoles(['/chats/bracket/roles'])
    device.forgetFails = 'The Keychain refused to forget the pairing.'
    const forgot = vi.fn()
    const paired = await connected(forgot)

    paired.pick('bracket', { lead: ASTRA })
    await vi.waitFor(() => expect(log).toEqual(['PUT /chats/bracket/roles']))
    paired.pick('bracket', { helper: null })
    await paired.forget()
    expect(paired.view().forgetError).toBe('The Keychain refused to forget the pairing.')
    expect(paired.forgetting()).toBe(false)
    answerNext()
    await laneTurn()

    expect(log).toEqual(['PUT /chats/bracket/roles'])
    await vi.waitFor(() => expect(paired.confirmed()).toBe(true))
    expect(shown(paired)).toEqual({ lead: ASTRA, helper: ASTRA })
    expect(forgot).not.toHaveBeenCalled()
  })

  it('rereads after a failed Forget only once the pick still going out is done, so one failed read does not keep Send off', async () => {
    const failLists = { next: 0 }
    const { log, answerNext } = computerWithRoles(['/chats/bracket/roles'], () => false, failLists)
    device.forgetFails = 'The Keychain refused to forget the pairing.'
    const paired = await connected()

    paired.pick('bracket', { lead: ASTRA })
    await vi.waitFor(() => expect(log).toEqual(['PUT /chats/bracket/roles']))
    await paired.forget()
    // The first list read after the pick fails. A read begun after it still lets Send go.
    failLists.next = 1
    answerNext()

    await vi.waitFor(() => expect(paired.confirmed()).toBe(true))
    expect(paired.view().error).toBeNull()
    expect(shown(paired)).toEqual({ lead: ASTRA, helper: ASTRA })
  })

  it('keeps the reason a pick was refused when it lands after a failed Forget', async () => {
    const { log, answerNext } = computerWithRoles(['/chats/bracket/roles'], (change) => 'lead' in change)
    device.forgetFails = 'The Keychain refused to forget the pairing.'
    const paired = await connected()

    paired.pick('bracket', { lead: ASTRA })
    await vi.waitFor(() => expect(log).toEqual(['PUT /chats/bracket/roles']))
    paired.pick('bracket', { helper: null })
    await paired.forget()
    answerNext()

    await vi.waitFor(() => expect(paired.confirmed()).toBe(true))
    expect(shown(paired)).toEqual({ lead: SOL, helper: ASTRA })
    expect(paired.view().error).toBe('GPT 6 Astra was retired by its provider.')
  })

  it('holds Send from a reconnect until a list read begun after it answers', async () => {
    const { answerNext } = computerWithRoles(['/chats'])
    answerWithDrafts({})
    const paired = new PairedComputer(computer, () => {})
    paired.watch()
    paired.refresh()
    stream.heard?.({ kind: 'connected' })
    expect(paired.view()).toMatchObject({ link: 'connected', reconnects: 1, held: true })

    // The read begun before the link came up answers first. It cannot know what the link missed.
    answerNext()
    await laneTurn()
    expect(paired.confirmed()).toBe(false)

    answerNext()
    await vi.waitFor(() => expect(paired.confirmed()).toBe(true))
  })

  it('holds Send the moment the desktop changes a chat, and lets it go once the reread shows its pair', async () => {
    const { desktopSets } = computerWithRoles()
    const paired = await connected()

    desktopSets({ lead: ASTRA, helper: null })
    stream.heard?.({ kind: 'event', event: { type: 'project', project: { id: 'bracket' } } })
    expect(paired.confirmed()).toBe(false)

    await vi.waitFor(() => expect(paired.confirmed()).toBe(true))
    expect(shown(paired)).toEqual({ lead: ASTRA, helper: null })
  })
})

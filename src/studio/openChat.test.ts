import { expect, it } from 'vitest'
import type { ChatEntry, ChatView } from '../../sidecar/src/protocol'
import { openChat } from './openChat'

const asked: ChatEntry = { id: 1, kind: 'user', text: 'A clip', images: [], files: [] }
const reply: ChatEntry = { id: 2, kind: 'assistant', model: { provider: 'anthropic', modelId: 'claude-opus-5-5' }, text: 'The clip is ready.', calls: [] }

const chat = (project: string, change: Partial<ChatView> = {}): ChatView =>
  ({ project, entries: [], running: false, waiting: null, turn: null, handoffs: [], seq: 1, ...change })

/** An open chat whose reads wait until the test answers them, with what it showed and what failed. */
function harness() {
  const reads: { project: string; answer: (view: ChatView) => Promise<void>; refuse: (message: string) => Promise<void> }[] = []
  const shown: { view: ChatView; recovered: string | null; landed: boolean }[] = []
  const failed: string[] = []
  const open = openChat({
    read: (project) =>
      new Promise((resolve, reject) => {
        // A read's answer lands after the awaits in the load that took it.
        const settle = async (run: () => void) => {
          run()
          await new Promise((wait) => setTimeout(wait))
        }
        reads.push({ project, answer: (view) => settle(() => resolve(view)), refuse: (message) => settle(() => reject(message)) })
      }),
    show: (view, recovered, landed) => shown.push({ view, recovered, landed }),
    fail: (message) => failed.push(message),
  })
  const latest = () => shown[shown.length - 1]
  const texts = () => latest().view.entries.map((entry) => entry.text)
  return { open, reads, shown, failed, latest, texts }
}

it('lands a load with the changes heard while it was out, by their seq', async () => {
  const { open, reads, shown, texts, latest } = harness()
  open.open('clip')
  open.heard(chat('clip', { entries: [reply], seq: 3 }))
  open.heard(chat('other', { entries: [asked], seq: 9 }))
  expect(shown).toHaveLength(0)

  await reads[0].answer(chat('clip', { entries: [asked], running: true, seq: 2 }))
  expect(texts()).toEqual(['A clip', 'The clip is ready.'])
  // The change was read after the load, so the turn it says ended stays ended.
  expect(latest().view.running).toBe(false)
})

it('never shows a turn as working again when a change read before the load arrives while it is out', async () => {
  const { open, reads, latest } = harness()
  open.open('clip')
  open.heard(chat('clip', { entries: [asked], running: true, seq: 2 }))
  await reads[0].answer(chat('clip', { entries: [asked, reply], running: false, seq: 3 }))
  expect(latest().view.running).toBe(false)
})

it("merges a change into a loaded chat at once, and ignores another chat's changes", async () => {
  const { open, reads, shown, texts, latest } = harness()
  open.open('clip')
  await reads[0].answer(chat('clip', { entries: [asked], running: true }))
  open.heard(chat('clip', { entries: [reply], seq: 2 }))
  expect(texts()).toEqual(['A clip', 'The clip is ready.'])
  expect(latest()).toMatchObject({ view: { running: false }, recovered: null })
  open.heard(chat('other', { entries: [asked], seq: 5 }))
  expect(shown).toHaveLength(2)
})

it('drops a load for a chat the person left, whether it answers or fails', async () => {
  const { open, reads, shown, failed } = harness()
  open.open('clip')
  open.open('bracket')
  open.open('gear')
  await reads[0].answer(chat('clip', { entries: [asked] }))
  await reads[1].refuse('The chat could not be loaded.')
  expect(shown).toHaveLength(0)
  expect(failed).toHaveLength(0)
  await reads[2].answer(chat('gear'))
  expect(shown.map(({ view }) => view.project)).toEqual(['gear'])
})

it('drops a load that answers after the window closed', async () => {
  const { open, reads, shown } = harness()
  open.open('clip')
  open.close()
  await reads[0].answer(chat('clip'))
  open.heard(chat('clip', { seq: 2 }))
  expect(shown).toHaveLength(0)
})

it('opens no chat on the start screen, and opening it again reads nothing', () => {
  const { open, reads } = harness()
  open.open(null)
  expect(open.reopen()).toBe(false)
  open.reload()
  expect(reads).toHaveLength(0)
})

it('tries a failed load again only when the chat is opened again, and only after the pending load failed', async () => {
  const { open, reads, failed, texts, latest } = harness()
  open.open('clip')
  expect(open.reopen()).toBe(false)
  expect(reads).toHaveLength(1)

  await reads[0].refuse('The chat could not be loaded.')
  expect(failed).toEqual(['The chat could not be loaded.'])
  expect(open.reopen()).toBe(true)
  expect(open.reopen()).toBe(false)
  expect(reads).toHaveLength(2)
  await reads[1].answer(chat('clip', { entries: [reply] }))
  expect(texts()).toEqual(['The clip is ready.'])
  // Opening it again already took the error away.
  expect(latest().recovered).toBeNull()

  expect(open.reopen()).toBe(false)
  expect(reads).toHaveLength(2)
})

it("keeps the newest reload's chat when the loads it replaced answer or fail late", async () => {
  const { open, reads, failed, texts } = harness()
  open.open('clip')
  open.reload()
  open.reload()
  await reads[2].answer(chat('clip', { entries: [asked, reply], seq: 5 }))
  await reads[0].answer(chat('clip', { entries: [asked], running: true, seq: 1 }))
  await reads[1].refuse('The chat could not be loaded.')
  expect(texts()).toEqual(['A clip', 'The clip is ready.'])
  expect(failed).toHaveLength(0)
})

it('keeps changes heard during a reload for it, and hands the next load the failed reload it recovers from', async () => {
  const { open, reads, failed, texts, latest } = harness()
  open.open('clip')
  await reads[0].answer(chat('clip', { entries: [asked] }))
  open.reload()
  await reads[1].refuse('The chat could not be loaded.')
  expect(failed).toEqual(['The chat could not be loaded.'])

  open.reload()
  open.heard(chat('clip', { entries: [reply], seq: 4 }))
  // A recovery that is still out keeps the chat from loading again when the person opens it.
  expect(open.reopen()).toBe(false)
  expect(reads).toHaveLength(3)
  await reads[2].answer(chat('clip', { entries: [asked], seq: 3 }))
  expect(texts()).toEqual(['A clip', 'The clip is ready.'])
  expect(latest().recovered).toBe('The chat could not be loaded.')
})

it('shows the changes heard after a reload failed, over the chat it last showed', async () => {
  const { open, reads, texts, latest } = harness()
  open.open('clip')
  await reads[0].answer(chat('clip', { entries: [asked] }))
  open.reload()
  await reads[1].refuse('The chat could not be loaded.')
  open.heard(chat('clip', { entries: [reply], seq: 4 }))
  expect(texts()).toEqual(['A clip', 'The clip is ready.'])
  expect(latest().landed).toBe(false)
})

it('hands the failed load to the newest of two reloads, so it recovers from it', async () => {
  const { open, reads, latest } = harness()
  open.open('clip')
  await reads[0].refuse('The chat could not be loaded.')
  open.reload()
  open.reload()
  await reads[2].answer(chat('clip', { entries: [asked] }))
  expect(latest()).toMatchObject({ recovered: 'The chat could not be loaded.', landed: true })
})

it("drops the changes heard before a reload went out, so an older run's news never outlasts the read", async () => {
  // A sidecar whose clock went back across a restart numbers its fresh read below the news of the run before it.
  const { open, reads, latest } = harness()
  open.open('clip')
  open.heard(chat('clip', { running: true, seq: 9 }))
  open.reload()
  await reads[1].answer(chat('clip', { entries: [asked], seq: 5 }))
  expect(latest().view.running).toBe(false)
})

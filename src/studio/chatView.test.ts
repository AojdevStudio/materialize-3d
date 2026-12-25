import { describe, expect, it } from 'vitest'
import type { ChatEntry, ChatView } from '../../sidecar/src/protocol'
import { merge } from './chatView'

const lead = { provider: 'faux', modelId: 'faux-a' }
const asked: ChatEntry = { id: 1, kind: 'user', text: 'Draw it', images: [], files: [] }
const answered: ChatEntry = { id: 2, kind: 'assistant', text: 'Here is the page.', calls: [], model: lead }
const read: ChatView = { project: 'desk-clip', entries: [asked], running: true, waiting: null, turn: null, work: null, handoffs: [], seq: 4 }

describe('a chat view taking a change', () => {
  it('shows the change itself when no chat is shown yet', () => {
    expect(merge(null, read)).toEqual(read)
  })

  it('takes a newer change whole, with every entry from both reads in id order', () => {
    const ended = { ...read, entries: [answered], running: false, seq: 6 }
    expect(merge(read, ended)).toEqual({ ...ended, entries: [asked, answered] })
  })

  it('keeps the entries of an older change but never puts back a running turn', () => {
    const shown = { ...read, running: false, seq: 6 }
    const stale = { ...read, entries: [answered], running: true, seq: 3 }
    expect(merge(shown, stale)).toEqual({ ...shown, entries: [asked, answered] })
  })

  it('keeps the shown state for a change from the same read', () => {
    const same = { ...read, running: false }
    expect(merge(read, same).running).toBe(true)
  })

  it('takes the newer copy of an entry the change repeats', () => {
    const edited = { ...answered, text: 'Here is the page, sliced.' }
    const shown = { ...read, entries: [asked, answered] }
    expect(merge(shown, { ...read, entries: [edited], seq: 5 }).entries).toEqual([asked, edited])
  })
})

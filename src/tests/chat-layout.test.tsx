import { readFileSync } from 'node:fs'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ChatView } from '../studio/Chat'
import type { ChatItem } from '../studio/transcript'

const ask: ChatItem = { kind: 'user', text: 'Make a 2x2 grid of 20 mm cubes', images: [], files: [] }
const reply: ChatItem = { kind: 'text', text: 'On it.' }
const scroll = vi.fn()
Element.prototype.scrollIntoView = scroll

const chat = (items: ChatItem[], running = false) => (
  <ChatView items={items} running={running} startedMs={undefined} onError={() => {}} />
)

beforeAll(() => {
  const style = document.createElement('style')
  style.textContent = readFileSync(`${import.meta.dirname}/../studio/studio.css`, 'utf8')
  document.head.append(style)
})

afterEach(cleanup)

describe('ChatView', () => {
  it('pushes a short chat down to the composer', () => {
    render(chat([ask, reply]))
    const first = screen.getByTestId('messages').firstElementChild as Element
    expect(getComputedStyle(first).marginTop).toBe('auto')
  })

  it('scrolls the newest message into view after a send and after a turn ends', () => {
    const { rerender } = render(chat([ask]))
    scroll.mockClear()
    rerender(chat([ask, ask], true))
    expect(scroll).toHaveBeenCalledWith({ block: 'end' })
    scroll.mockClear()
    rerender(chat([ask, ask]))
    expect(scroll).toHaveBeenCalledWith({ block: 'end' })
  })

  it('scrolls a handoff’s result into view when it ends while the turn still runs, though it adds no line', () => {
    const lead = { provider: 'codex', modelId: 'gpt-6.2-sol' }
    const helper = { provider: 'claudeAgent', modelId: 'claude-opus-5-5' }
    const handoff: ChatItem = { kind: 'handoff', id: 'h1', lead, helper, task: 'Check the fit', state: 'running' }
    const { rerender } = render(chat([ask, handoff], true))
    scroll.mockClear()
    rerender(chat([ask, { ...handoff, state: 'done', result: 'It fits, with 0.2 mm to spare.' }], true))
    expect(scroll).toHaveBeenCalledWith({ block: 'end' })
  })

  it('keeps its place while hidden, and on showing again follows only what changed meanwhile', () => {
    const hidden = (items: ChatItem[], hide: boolean) => (
      <ChatView items={items} running={false} startedMs={undefined} hidden={hide} onError={() => {}} />
    )
    const { rerender } = render(hidden([ask], false))
    // Nothing changes while hidden: showing again keeps the reader's place.
    rerender(hidden([ask], true))
    scroll.mockClear()
    rerender(hidden([ask], false))
    expect(scroll).not.toHaveBeenCalled()
    // A reply comes in the very render that hides the chat: nothing scrolls while hidden, and showing again follows it.
    rerender(hidden([ask, reply], true))
    expect(scroll).not.toHaveBeenCalled()
    rerender(hidden([ask, reply], false))
    expect(scroll).toHaveBeenCalledWith({ block: 'end' })
  })

  it('shows a message’s picture where it loads from, and by its name where none is given, as on a phone', () => {
    const photo: ChatItem = { ...ask, images: ['refs/shelf.jpg'] }
    const { rerender } = render(<ChatView pictureUrl={(rel) => `m3dfile://p/${rel}`} items={[photo]} running={false} startedMs={undefined} onError={() => {}} />)
    expect(screen.getByRole('img', { name: 'refs/shelf.jpg' }).getAttribute('src')).toBe('m3dfile://p/refs/shelf.jpg')
    rerender(chat([photo]))
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText('shelf.jpg')).toBeTruthy()
  })
})

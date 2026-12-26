import fc from 'fast-check'
import { expect, it } from 'vitest'
import type { MobileChat, ProjectStatus } from '../../sidecar/src/protocol'
import { libraryViews, matches, shown } from './find'

it('finds every word in any order despite accents, case and spaces, but requires them all', () => {
  const word = fc.stringMatching(/^[a-z]{1,12}$/)
  fc.assert(
    fc.property(fc.array(word, { minLength: 1, maxLength: 8 }), (words) => {
      const title = words.map((word) => `Café-${word}`).join(' ')
      const query = `  CAFE   ${[...words].reverse().join('\t').toUpperCase()}  `
      expect(matches(title, query)).toBe(true)
      expect(matches(title, `${query}42`)).toBe(false)
    }),
    { numRuns: 300 },
  )
})

it('accepts part of a name, an accented query, or a blank field', () => {
  expect(matches('Desk cable clip', 'clíp cab')).toBe(true)
  expect(matches('Desk cable clip', '  ')).toBe(true)
})

it('knows letters that differ only by case, and keeps apart letters that a mark makes different', () => {
  expect(matches('ΟΣ', 'οσ')).toBe(true)
  expect(matches('Λόγος', 'ΛΟΓΟΣ')).toBe(true)
  expect(matches('Straße', 'STRASSE')).toBe(true)
  expect(matches('Straße', 'STRAẞE')).toBe(true)
  expect(matches('STRAẞE', 'straße')).toBe(true)
  expect(matches('バッグ', 'パック')).toBe(false)
  expect(matches('バッグ', 'バッ')).toBe(true)
  expect(matches('Чайник', 'чаиник')).toBe(false)
  // A word that ends on the plain letter is not the start of the marked one.
  for (const [title, query] of [['バッグ', 'バック'], ['バッグ', 'ハ'], ['Чайник', 'чаи'], ['Ёлка', 'е'], ['한글', '하']]) {
    expect(matches(title, query), `${query} in ${title}`).toBe(false)
  }
})

it('finds a name by itself and by its start in any script, however its letters are composed', () => {
  const letters = fc.array(fc.constantFrom(...'aéñßøΟσςάбйёバグパ한글하नि'.normalize('NFC')), { minLength: 1, maxLength: 8 })
  const form = fc.constantFrom('NFC', 'NFD')
  fc.assert(
    fc.property(letters, fc.nat(), form, form, (name, cut, kept, typed) => {
      const title = name.join('')
      const start = name.slice(0, 1 + (cut % name.length)).join('')
      expect(matches(title.normalize(kept), title.normalize(typed))).toBe(true)
      expect(matches(title.normalize(kept), start.normalize(typed))).toBe(true)
    }),
    { numRuns: 500 },
  )
})

const chat = (id: string, change: Partial<ProjectStatus>): MobileChat => ({
  id, title: id, createdMs: 0, lead: { provider: 'anthropic', modelId: 'lead' }, helper: null,
  status: { running: false, printed: false, printFiles: 0, parts: 0, lastMs: 0, ...change },
})

it('shows only designs with something to open in every Library view', () => {
  const chats = [chat('a', { printed: true }), chat('b', { printed: true, parts: 1 }), chat('c', { parts: 1 }), chat('d', { printFiles: 1 }), chat('e', {})]
  const ids = libraryViews.map(({ includes }) => chats.filter(includes).map(({ id }) => id).join(''))
  expect(ids).toEqual(['bcd', 'd', 'b'])
})

it('keeps list order and the same priority as the row when more than one standing fits', () => {
  const chats = [
    chat('a', { running: true, printed: true }),
    chat('b', { printed: true, printFiles: 1 }),
    chat('c', { parts: 1, printFiles: 1 }),
    chat('d', { parts: 1 }),
    chat('e', {}),
    chat('f', { running: true, parts: 1 }),
  ]
  expect(shown(chats, null)).toEqual(chats)
  expect(shown(chats, 'working')).toEqual([chats[0], chats[5]])
  expect(shown(chats, 'printed')).toEqual([chats[1]])
  expect(shown(chats, 'ready')).toEqual([chats[2]])
  expect(shown(chats, 'made')).toEqual([chats[3]])
  expect(shown(chats, 'empty')).toEqual([chats[4]])
})

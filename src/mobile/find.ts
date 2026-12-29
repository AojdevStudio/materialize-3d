import { standingOf, type Standing, type DesignStatus, type ListedDesign } from './designs'

/**
 * Text without the differences a search looks past: case, and the accents on Latin and Greek letters. In other scripts a
 * mark can make another letter, as in Japanese and Russian, so there it stays. Upper case is the fold, since a Greek
 * sigma has two lower cases, and by way of lower case, since a German ẞ is its own upper case. The letters are composed again, so a plain letter never matches the start of a marked one.
 */
const fold = (text: string) => text.normalize('NFD').replace(/([\p{Script=Latin}\p{Script=Greek}])\p{M}+/gu, '$1').toLowerCase().toUpperCase().normalize('NFC')

export function matches(title: string, query: string): boolean {
  const name = fold(title)
  return fold(query).trim().split(/\s+/).every((word) => name.includes(word))
}

export function shown(chats: ListedDesign[], standing: Standing | null): ListedDesign[] {
  return standing === null ? chats : chats.filter((chat) => standingOf(chat.status) === standing)
}

/** An older Mac's list may not yet say whether there is a model to open. */
const hasModel = ({ parts, printFiles }: DesignStatus) => printFiles > 0 || (parts === undefined ? undefined : parts > 0)

export const libraryViews = [
  {
    label: 'All models',
    includes: ({ status }: ListedDesign) => hasModel(status),
    empty: 'No models yet',
    hint: 'Open a design and ask for a model. It shows here when it is ready.',
  },
  {
    label: 'Print files',
    includes: ({ status }: ListedDesign) => status.printFiles > 0,
    empty: 'No print files yet',
    hint: 'Open a design and ask for a print file. It shows here when it is ready.',
  },
  {
    label: 'Printed',
    includes: ({ status }: ListedDesign) => status.printed && hasModel(status),
    empty: 'Nothing marked printed',
    hint: 'Mark a design printed on your Mac to see it here.',
  },
] as const

export type LibraryView = (typeof libraryViews)[number]

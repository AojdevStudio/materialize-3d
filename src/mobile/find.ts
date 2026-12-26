import type { MobileChat, ProjectStatus } from '../../sidecar/src/protocol'
import { standingOf, type Standing } from './designs'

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

export function shown(chats: MobileChat[], standing: Standing | null): MobileChat[] {
  return standing === null ? chats : chats.filter((chat) => standingOf(chat.status) === standing)
}

/** The Mac can mark a design printed before it has a model, but a tile opens on one. */
const hasModel = ({ parts, printFiles }: ProjectStatus) => parts > 0 || printFiles > 0

export const libraryViews = [
  {
    label: 'All models',
    includes: ({ status }: MobileChat) => hasModel(status),
    empty: 'No models yet',
    hint: 'Open a design and ask for a model. It shows here when it is ready.',
  },
  {
    label: 'Print files',
    includes: ({ status }: MobileChat) => status.printFiles > 0,
    empty: 'No print files yet',
    hint: 'Open a design and ask for a print file. It shows here when it is ready.',
  },
  {
    label: 'Printed',
    includes: ({ status }: MobileChat) => status.printed && hasModel(status),
    empty: 'Nothing marked printed',
    hint: 'Mark a design printed on your Mac to see it here.',
  },
] as const

export type LibraryView = (typeof libraryViews)[number]

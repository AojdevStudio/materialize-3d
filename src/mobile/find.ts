import type { MobileChat } from '../../sidecar/src/protocol'
import { standingOf, type Standing } from './designs'

/**
 * Text without the differences a search looks past: case, and the accents on Latin and Greek letters. In other scripts a
 * mark can make another letter, as in Japanese and Russian, so there it stays. Upper case is the fold, since a Greek
 * sigma has two lower cases. The letters are composed again, so a plain letter never matches the start of a marked one.
 */
const fold = (text: string) => text.normalize('NFD').replace(/([\p{Script=Latin}\p{Script=Greek}])\p{M}+/gu, '$1').toUpperCase().normalize('NFC')

export function matches(title: string, query: string): boolean {
  const name = fold(title)
  return fold(query).trim().split(/\s+/).every((word) => name.includes(word))
}

export function shown(chats: MobileChat[], standing: Standing | null): MobileChat[] {
  return standing === null ? chats : chats.filter((chat) => standingOf(chat.status) === standing)
}

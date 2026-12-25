import type { MobileChat } from '../../sidecar/src/protocol'
import { standingOf, type Standing } from './designs'

const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

export function matches(title: string, query: string): boolean {
  const name = fold(title)
  return fold(query).trim().split(/\s+/).every((word) => name.includes(word))
}

export function shown(chats: MobileChat[], standing: Standing | null): MobileChat[] {
  return standing === null ? chats : chats.filter((chat) => standingOf(chat.status) === standing)
}

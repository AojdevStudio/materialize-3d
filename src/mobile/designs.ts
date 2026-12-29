import type { MobileChat, ProjectStatus } from '../../sidecar/src/protocol'
import { groupOf } from '../studio/sidebarGroups'

export type DesignStatus = Omit<ProjectStatus, 'parts'> & { parts?: number }
export type ListedDesign = Omit<MobileChat, 'status'> & { status: DesignStatus }

export type Standing = 'working' | 'printed' | 'ready' | 'made' | 'empty'

export const standings = {
  working: { label: 'Working', tone: 'working', icon: 'progress' },
  printed: { label: 'Printed', tone: 'muted', icon: 'printed' },
  ready: { label: 'Ready to print', tone: 'ready', icon: 'ready' },
  made: { label: 'Model made', tone: 'muted', icon: 'model' },
  empty: { label: 'No model yet', tone: 'muted', icon: 'empty' },
} as const satisfies Record<Standing, { label: string; tone: string; icon: string }>

export function standingOf(status: DesignStatus): Standing | null {
  const group = groupOf(status)
  if (group !== 'drafts') return group
  if (status.parts === undefined) return null
  return status.parts > 0 ? 'made' : 'empty'
}

export function standingLine(status: DesignStatus, online: boolean) {
  const standing = standingOf(status)
  if (!standing) return { label: '', text: '', tone: 'muted', icon: 'unknown' } as const
  if (standing === 'working' && !online) {
    const label = 'Was working when last seen'
    return { label, text: label, tone: 'muted', icon: 'unknown' } as const
  }
  const row = standings[standing]
  let detail = ''
  if (standing === 'ready') detail = status.printFiles === 1 ? 'print file made' : `${status.printFiles} print files`
  if (standing === 'printed') detail = 'you marked it'
  if (standing === 'made') detail = 'no print file yet'
  return { ...row, text: detail ? `${row.label} · ${detail}` : row.label }
}

/** Count local calendar days even when the clocks change. */
const day = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000

export function when(ms: number, now: number): string {
  const date = new Date(ms)
  const today = new Date(now)
  const minutes = Math.floor((now - ms) / 60_000)
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes} min ago`
  const days = day(today) - day(date)
  if (days === 0) return `${Math.floor(minutes / 60)} hr ago`
  if (days === 1) return 'Yesterday'
  if (days < 7) return date.toLocaleDateString('en-US', { weekday: 'short' })
  const year = date.getFullYear() === today.getFullYear() ? undefined : 'numeric'
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year })
}

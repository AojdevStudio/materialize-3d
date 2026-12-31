import type { ChatEntry, VersionSizeValue, VersionSummary } from '../../sidecar/src/protocol'
import { fileName } from './files'

export type SizeDiffItem = {
  id: string
  label: string
  from: number
  to: number
  unit: 'mm' | ''
}

export type VersionComparison = {
  leftHeadline: string
  rightHeadline: string
  delta?: string
  leftDetail: string
  rightDetail: string
  changes: SizeDiffItem[]
}

export function fmtNumber(value: number): string {
  if (!Number.isFinite(value)) return '0'
  return String(Number(value.toFixed(3)))
}

function deltaWords(label: string, diff: number, unit: 'mm' | ''): string {
  const abs = fmtNumber(Math.abs(diff))
  const suffix = unit ? ` ${unit}` : ''
  const lower = label.toLowerCase()
  if (/opening|width|gap|slot|clearance|diameter|bore|hole/.test(lower)) {
    return diff > 0 ? `${abs}${suffix} wider` : `${abs}${suffix} narrower`
  }
  if (/height|tall/.test(lower)) {
    return diff > 0 ? `${abs}${suffix} taller` : `${abs}${suffix} shorter`
  }
  if (/depth|deep/.test(lower)) {
    return diff > 0 ? `${abs}${suffix} deeper` : `${abs}${suffix} shallower`
  }
  if (/length|long/.test(lower)) {
    return diff > 0 ? `${abs}${suffix} longer` : `${abs}${suffix} shorter`
  }
  if (/thick|wall/.test(lower)) {
    return diff > 0 ? `${abs}${suffix} thicker` : `${abs}${suffix} thinner`
  }
  return diff > 0 ? `+${abs}${suffix}` : `−${abs}${suffix}`
}

function flattenNumericParams(value: unknown, prefix = '', out: Map<string, number> = new Map()): Map<string, number> {
  if (typeof value === 'number' && Number.isFinite(value) && prefix) {
    out.set(prefix, value)
    return out
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) {
      flattenNumericParams(child, prefix ? `${prefix}.${key}` : key, out)
    }
  }
  return out
}

function humanizeParamKey(path: string): string {
  const leaf = path.split('.').pop() ?? path
  const cleaned = leaf
    .replace(/_mm$/i, '')
    .replace(/\.mm$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim()
  if (!cleaned) return path
  return cleaned[0]!.toUpperCase() + cleaned.slice(1)
}

function diffSizeValues(left: VersionSizeValue[], right: VersionSizeValue[]): SizeDiffItem[] {
  const leftMap = new Map(left.map((s) => [s.id, s]))
  const out: SizeDiffItem[] = []
  for (const r of right) {
    const l = leftMap.get(r.id)
    if (l && Math.abs(r.value - l.value) > 1e-6) {
      out.push({ id: r.id, label: r.label, from: l.value, to: r.value, unit: r.unit })
    }
  }
  return out
}

function diffParams(left?: Record<string, unknown>, right?: Record<string, unknown>): SizeDiffItem[] {
  if (!left || !right) return []
  const lMap = flattenNumericParams(left)
  const rMap = flattenNumericParams(right)
  const out: SizeDiffItem[] = []
  for (const [key, rVal] of rMap) {
    const lVal = lMap.get(key)
    if (lVal !== undefined && Math.abs(rVal - lVal) > 1e-6) {
      out.push({ id: key, label: humanizeParamKey(key), from: lVal, to: rVal, unit: 'mm' })
    }
  }
  return out
}

/** What differs, sizes the person can adjust first. The number in `params.json` behind such a size is not named twice. */
function changesBetween(left: VersionSummary, right: VersionSummary): SizeDiffItem[] {
  const sizes = diffSizeValues(left.sizes, right.sizes)
  const rest = diffParams(left.params, right.params).filter((param) => {
    const leaf = param.id.split('.').pop() ?? param.id
    return !right.sizes.some((size) => {
      if (Array.isArray(size.path) && size.path.length > 0) return size.path.join('.') === param.id
      return (
        size.id === param.id ||
        (size.id === leaf &&
          sizes.some(
            (diff) =>
              diff.id === size.id &&
              Math.abs(diff.from - param.from) <= 1e-6 &&
              Math.abs(diff.to - param.to) <= 1e-6,
          ))
      )
    })
  })
  return [...sizes, ...rest]
}

function checkSummary(checks: string[]): string | undefined {
  if (checks.length === 0) return undefined
  const hasOk = checks.some((line) => /^check ok:/i.test(line))
  const fits = checks.filter((line) => /^fit\s+/i.test(line)).length
  if (hasOk && fits >= 1) return 'Checks passed.'
  if (hasOk) return 'Checks passed.'
  return undefined
}

function joinDetails(...parts: (string | undefined)[]): string {
  return parts
    .map((p) => p?.trim())
    .filter((p): p is string => Boolean(p))
    .join(' · ')
}

/** Computes the user-facing difference between two versions from their sizes.json and params.json (or falls back to what was asked). */
export function compareVersions(left: VersionSummary, right: VersionSummary): VersionComparison {
  const changes = changesBetween(left, right)
  const rightChecks = checkSummary(right.checks)

  if (changes.length > 0) {
    const primary = changes[0]!
    const unit = primary.unit ? ` ${primary.unit}` : ''
    const subject = primary.label.toLowerCase()
    const extras = changes
      .slice(1, 3)
      .map((c) => `${c.label} ${fmtNumber(c.from)} → ${fmtNumber(c.to)}${c.unit ? ` ${c.unit}` : ''}`)
      .join(', ')
    return {
      leftHeadline: `${fmtNumber(primary.from)}${unit} ${subject}`,
      rightHeadline: `${fmtNumber(primary.to)}${unit} ${subject}`,
      delta: deltaWords(primary.label, primary.to - primary.from, primary.unit),
      leftDetail: left.label,
      rightDetail: joinDetails(right.label, extras || undefined, rightChecks),
      changes,
    }
  }

  return {
    leftHeadline: `Version ${left.number}`,
    rightHeadline: `Version ${right.number}`,
    leftDetail: left.label || fileName(left.modelRel),
    rightDetail: joinDetails(right.label || fileName(right.modelRel), rightChecks),
    changes: [],
  }
}

/** Short subtitle shown under "Version N" at the bottom-left of the finished screen (frame 08). */
export function versionSubtitle(version: VersionSummary, previous?: VersionSummary): string {
  if (previous) {
    const changes = changesBetween(previous, version)
    if (changes.length === 1) {
      const only = changes[0]!
      return `${fmtNumber(only.to)}${only.unit ? ` ${only.unit}` : ''} ${only.label.toLowerCase()}`
    }
  }
  if (version.label) return version.label
  if (version.sizes.length > 0) {
    const first = version.sizes[0]!
    return `${fmtNumber(first.value)} ${first.unit} ${first.label.toLowerCase()}`
  }
  return fileName(version.modelRel)
}

/** Picks the initial pair of versions to compare: the current version on the right, and an adjacent version on the left. */
export function defaultComparePair(
  versions: VersionSummary[],
  current: number | null,
): { left: VersionSummary; right: VersionSummary } | null {
  if (versions.length < 2) return null
  const rightIndex = current !== null ? versions.findIndex((v) => v.number === current) : versions.length - 1
  const resolvedRight = rightIndex >= 0 ? rightIndex : versions.length - 1
  const resolvedLeft = resolvedRight > 0 ? resolvedRight - 1 : versions.length - 1
  return { left: versions[resolvedLeft]!, right: versions[resolvedRight]! }
}

/** Finds the version created by the newest assistant answer in the conversation (for frame 09). */
export function latestAnswerVersion(versions: VersionSummary[], entries: ChatEntry[]): VersionSummary | undefined {
  if (versions.length === 0) return undefined
  const byEntry = new Map<number, VersionSummary>()
  for (const version of versions) {
    if (version.assistantEntryId !== undefined) byEntry.set(version.assistantEntryId, version)
  }
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!
    if (entry.kind === 'assistant') {
      const match = byEntry.get(entry.id)
      if (match) return match
    }
  }
  return [...versions].reverse().find((v) => v.source === 'turn' || v.source === 'initial') ?? versions[versions.length - 1]
}

import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { guarded } from './storage'

type Op = { kind: 'get'; key: string } | { kind: 'set'; key: string; value: string } | { kind: 'remove'; key: string }

const key = fc.constantFrom('a', 'b', 'm3d.analytics.consent')
const op: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant('get' as const), key }),
  fc.record({ kind: fc.constant('set' as const), key, value: fc.string() }),
  fc.record({ kind: fc.constant('remove' as const), key }),
)

/** What a storage call can throw: the DOM's own errors, and anything else a webview or a shim might raise. */
const thrown = fc.oneof(
  fc.constantFrom('QuotaExceededError', 'SecurityError', 'InvalidStateError').map((name) => new DOMException(name, name)),
  fc.anything(),
)

/** A storage step that fails or works, drawn per call. */
const step = fc.option(thrown, { freq: 2 }).map((error) => (error === null ? { works: true as const } : { works: false as const, error }))

/** A Storage backed by `saved`, where each call takes the next step from `steps` and throws when that step fails. */
function flaky(saved: Map<string, string>, steps: Iterator<{ works: true } | { works: false; error: unknown }>): Storage {
  const next = () => {
    const taken = steps.next()
    if (!taken.done && !taken.value.works) throw taken.value.error
  }
  return {
    getItem: (k) => (next(), saved.get(k) ?? null),
    setItem: (k, v) => (next(), void saved.set(k, v)),
    removeItem: (k) => (next(), void saved.delete(k)),
    clear: () => saved.clear(),
    key: () => null,
    get length() {
      return saved.size
    },
  }
}

describe('guarded storage', () => {
  it('lets no throw from opening or using storage reach the caller, and a read finds what storage holds or null', () => {
    fc.assert(
      fc.property(fc.array(op, { maxLength: 30 }), fc.infiniteStream(step), fc.infiniteStream(step), (ops, opens, calls) => {
        const saved = new Map<string, string>()
        const storage = flaky(saved, calls[Symbol.iterator]())
        const opening = opens[Symbol.iterator]()
        const safe = guarded(() => {
          const taken = opening.next()
          if (!taken.done && !taken.value.works) throw taken.value.error
          return storage
        })
        for (const each of ops) {
          if (each.kind === 'get') {
            const before = saved.get(each.key) ?? null
            const read = safe.get(each.key)
            expect(read === null || read === before).toBe(true)
          } else if (each.kind === 'set') {
            safe.set(each.key, each.value)
          } else {
            safe.remove(each.key)
          }
        }
      }),
    )
  })

  it('behaves as the storage it wraps when nothing throws', () => {
    fc.assert(
      fc.property(fc.array(op, { maxLength: 30 }), (ops) => {
        const model = new Map<string, string>()
        const storage = flaky(new Map(), [][Symbol.iterator]())
        const safe = guarded(() => storage)
        for (const each of ops) {
          if (each.kind === 'get') {
            expect(safe.get(each.key)).toBe(model.get(each.key) ?? null)
          } else if (each.kind === 'set') {
            safe.set(each.key, each.value)
            model.set(each.key, each.value)
          } else {
            safe.remove(each.key)
            model.delete(each.key)
          }
        }
      }),
    )
  })
})

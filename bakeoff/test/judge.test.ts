import { expect, test } from 'bun:test'
import fc from 'fast-check'
import { stripPng } from '../src/judge'

const crc = new Uint8Array(4)
const chunk = (type: string, data: Uint8Array) => {
  const out = new Uint8Array(12 + data.length)
  new DataView(out.buffer).setUint32(0, data.length)
  out.set(new TextEncoder().encode(type), 4)
  out.set(data, 8)
  out.set(crc, 8 + data.length)
  return out
}
const join = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}
const SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

test('a stripped PNG keeps its image chunks in order and drops every text and time chunk', () => {
  const type = fc.constantFrom('IHDR', 'IDAT', 'tEXt', 'iTXt', 'zTXt', 'tIME', 'pHYs', 'IEND')
  fc.assert(
    fc.property(fc.array(fc.tuple(type, fc.uint8Array({ maxLength: 40 })), { maxLength: 12 }), (chunks) => {
      const stripped = stripPng(join([SIGNATURE, ...chunks.map(([t, d]) => chunk(t, d))]))
      const kept = chunks.filter(([t]) => !['tEXt', 'iTXt', 'zTXt', 'tIME'].includes(t))
      expect(stripped).toEqual(join([SIGNATURE, ...kept.map(([t, d]) => chunk(t, d))]))
    }),
    { numRuns: 300 },
  )
})

import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BAKEOFF_DIR, FROZEN, firstMessage, PROMPTS } from '../src/frozen'

test('the frozen rules and prompts are byte for byte the copies the cycle froze', () => {
  for (const [name, sha] of Object.entries(FROZEN)) {
    expect(createHash('sha256').update(readFileSync(join(BAKEOFF_DIR, name))).digest('hex')).toBe(sha)
  }
  expect(FROZEN['rules.md']).toBe('25f5685ca3db25e80ed175606010dc39de2bd0fc63c547fee4c230a17bdb9a50')
  expect(FROZEN['prompts.json']).toBe('e9637440291524e451dc868d578b95c8980b9654d01fc2e08cedfa04be0f8fe0')
})

test('every first message is the text, a blank line, and the suffix with no placeholder left', () => {
  expect(PROMPTS).toHaveLength(10)
  for (const p of PROMPTS) {
    const message = firstMessage(p)
    expect(message.startsWith(`${p.text}\n\nWork on your own.`)).toBe(true)
    expect(message).not.toMatch(/<id>|<parts>/)
    expect(message).toContain(`print/${p.id}.3mf`)
    for (const part of p.parts) expect(message).toContain(part)
  }
})

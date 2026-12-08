import { expect, test } from 'bun:test'
import { programIndex, slicedCheck } from '../src/score'

const info = (gcode: string[], plates: { index: string; objects: number }[], error: string | null = null) => ({ sha256: 'x', error, gcodePlates: gcode, plates })

test('a sliced 3MF counts only the objects of its one plate with G-code', () => {
  expect(slicedCheck(info(['Metadata/plate_1.gcode'], [{ index: '1', objects: 2 }]), 2).pass).toBe(true)
  // One object on each of two plates, with G-code for only one: two parts were not sliced together.
  expect(slicedCheck(info(['Metadata/plate_1.gcode'], [{ index: '1', objects: 1 }, { index: '2', objects: 1 }]), 2).pass).toBe(false)
  expect(slicedCheck(info(['Metadata/plate_1.gcode', 'Metadata/plate_2.gcode'], [{ index: '1', objects: 1 }, { index: '2', objects: 1 }]), 2).pass).toBe(false)
  expect(slicedCheck(info([], [], 'BadZipFile: File is not a zip file'), 1).pass).toBe(false)
})

test('the program a uv run call runs is found past every flag and its value', () => {
  expect(programIndex(['run', '--python', 'python3', 'python', '-c', 'x'])).toBe(3)
  expect(programIndex(['run', '--with', 'manifold3d', '--with', 'numpy', 'python', 'build/model.py'])).toBe(5)
  expect(programIndex(['run', '--with=numpy', 'python3', 'x.py'])).toBe(2)
  expect(programIndex(['run', '--isolated', '--', 'python', 'x'])).toBe(3)
  expect(programIndex(['pip', 'install', 'x'])).toBe(-1)
})

test('an STL the harness cannot read fails the delivery check instead of throwing', async () => {
  const { chmodSync, mkdtempSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { delivered } = await import('../src/score')
  const { prompt } = await import('../src/frozen')
  const { sha256 } = await import('../src/sidecar')
  const dir = mkdtempSync(join(tmpdir(), 'bakeoff-unreadable-'))
  writeFileSync(join(dir, 'cap.stl'), 'solid x\nendsolid x\n')
  // A successful slice of this very file, so the check goes on to read it: before the fix, that read threw.
  const receipt = {
    operation: 'op',
    startedAt: 0,
    endedAt: 1,
    inputs: ['cap.stl'],
    inputSha: { 'cap.stl': sha256(join(dir, 'cap.stl')) },
    output: 'print/p01-press-cap.3mf',
    ok: true,
    outputSha: 'x',
    error: null,
    answer: null,
  }
  chmodSync(join(dir, 'cap.stl'), 0o000)
  expect(await delivered(prompt('p01-press-cap'), dir, [receipt])).toBe(false)
})

import { expect, test } from 'bun:test'
import { slicedCheck } from '../src/score'

const info = (gcode: string[], plates: { index: string; objects: number }[], error: string | null = null) => ({ sha256: 'x', error, gcodePlates: gcode, plates })

test('a sliced 3MF counts only the objects of its one plate with G-code', () => {
  expect(slicedCheck(info(['Metadata/plate_1.gcode'], [{ index: '1', objects: 2 }]), 2).pass).toBe(true)
  // One object on each of two plates, with G-code for only one: two parts were not sliced together.
  expect(slicedCheck(info(['Metadata/plate_1.gcode'], [{ index: '1', objects: 1 }, { index: '2', objects: 1 }]), 2).pass).toBe(false)
  expect(slicedCheck(info(['Metadata/plate_1.gcode', 'Metadata/plate_2.gcode'], [{ index: '1', objects: 1 }, { index: '2', objects: 1 }]), 2).pass).toBe(false)
  expect(slicedCheck(info([], [], 'BadZipFile: File is not a zip file'), 1).pass).toBe(false)
})

import fc from 'fast-check'
import { expect, it } from 'vitest'
import type { ProjectFile } from './api'
import { projectFiles, type PanelMove } from './projectFiles'

const file = (rel: string, modifiedMs: number): ProjectFile => ({ rel, size: 10, modifiedMs })

/** The open project's files, whose lists wait until the test answers them, with what they showed and what failed. */
function harness() {
  const lists: { project: string; answer: (files: ProjectFile[]) => Promise<void>; refuse: (message: string) => Promise<void> }[] = []
  let at = 0
  const shown: { at: number; files: ProjectFile[]; move: PanelMove }[] = []
  const failed: { at: number; message: string }[] = []
  const files = projectFiles({
    list: (project) =>
      new Promise((resolve, reject) => {
        // A list's answer lands after the awaits in the refresh that took it.
        const settle = async (run: () => void) => {
          run()
          await new Promise((wait) => setImmediate(wait))
        }
        lists.push({ project, answer: (f) => settle(() => resolve(f)), refuse: (message) => settle(() => reject(message)) })
      }),
    show: (f, move) => shown.push({ at: at++, files: f, move }),
    fail: (message) => failed.push({ at: at++, message }),
  })
  return { files, lists, shown, failed }
}

it('shows a list only when it is newer than every list shown for the project still open, and fails out loud only then, whatever order switches, lists, and answers come in', async () => {
  type Step = { k: 'refresh' } | { k: 'open'; project: string | null } | { k: 'close' } | { k: 'settle'; pick: number; fail: boolean; ms: number }
  // Lists and answers come often, and switches seldom, so most runs hold overlapping lists for one project.
  const step: fc.Arbitrary<Step> = fc.oneof(
    { arbitrary: fc.constant({ k: 'refresh' as const }), weight: 4 },
    { arbitrary: fc.record({ k: fc.constant('settle' as const), pick: fc.nat(), fail: fc.boolean(), ms: fc.nat(3) }), weight: 4 },
    { arbitrary: fc.constantFrom('clip', 'knob', null).map((project) => ({ k: 'open' as const, project })), weight: 1 },
    { arbitrary: fc.constant({ k: 'close' as const }), weight: 1 },
  )
  await fc.assert(
    fc.asyncProperty(fc.array(step, { maxLength: 30 }), async (steps) => {
      const { files, lists, shown, failed } = harness()
      // What the test knows: the open project, and a number bumped by every switch and the close.
      let open: string | null = 'clip'
      let switches = 0
      files.open(open)
      const madeIn: number[] = []
      const madeFor: string[] = []
      const pending: number[] = []
      /** The newest list shown since the last switch. A failure shows nothing, so it never hides an older list's answer. */
      let newest = -1
      for (const s of steps) {
        if (s.k === 'open' || s.k === 'close') {
          s.k === 'open' ? files.open(s.project) : files.close()
          open = s.k === 'open' ? s.project : null
          switches += 1
          newest = -1
        } else if (s.k === 'refresh') {
          void files.refresh()
          if (open !== null) {
            madeIn.push(switches)
            madeFor.push(open)
            pending.push(lists.length - 1)
          }
        } else if (pending.length > 0) {
          const [i] = pending.splice(s.pick % pending.length, 1)
          const [shows, fails] = [shown.length, failed.length]
          // List i names itself, and its guide's time picks whether it opens the panel, takes it over, or keeps its view.
          const listed = [file(`guide-${i}.html`, s.ms)]
          await (s.fail ? lists[i].refuse(`list ${i}`) : lists[i].answer(listed))
          const lands = madeIn[i] === switches && i > newest
          expect(lists[i].project).toBe(madeFor[i])
          expect([shown.length - shows, failed.length - fails]).toEqual(lands ? (s.fail ? [0, 1] : [1, 0]) : [0, 0])
          if (lands && s.fail) expect(failed[failed.length - 1].message).toBe(`list ${i}`)
          if (lands && !s.fail) expect(shown[shown.length - 1].files).toEqual(listed)
          if (lands && !s.fail) newest = i
        }
      }
      expect(lists.length).toBe(madeIn.length)
    }),
    { numRuns: 300 },
  )
})

it('opens on the first view, lets a newer guide, model, or drawing take the panel over, and not a new print file', async () => {
  const { files, lists, shown } = harness()
  files.open('clip')
  const guide = file('guide.html', 1)
  void files.refresh()
  await lists[0].answer([guide])
  void files.refresh()
  await lists[1].answer([guide, file('print/part.3mf', 2)])
  void files.refresh()
  await lists[2].answer([guide, file('part.stl', 3)])
  expect(shown.map((s) => s.move)).toEqual([{ opensOn: 'guide' }, null, { takesOver: 'model' }])
})

it('shows an older list that answers after a newer list failed, as the failure showed no files', async () => {
  const { files, lists, shown, failed } = harness()
  files.open('clip')
  void files.refresh()
  void files.refresh()
  await lists[1].refuse('The engine stopped.')
  await lists[0].answer([file('part.stl', 1)])
  expect(failed.map((f) => f.message)).toEqual(['The engine stopped.'])
  expect(shown.map((s) => s.files)).toEqual([[file('part.stl', 1)]])
})

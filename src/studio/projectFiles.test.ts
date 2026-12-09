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
          await new Promise((wait) => setTimeout(wait))
        }
        lists.push({ project, answer: (f) => settle(() => resolve(f)), refuse: (message) => settle(() => reject(message)) })
      }),
    show: (f, move) => shown.push({ at: at++, files: f, move }),
    fail: (message) => failed.push({ at: at++, message }),
  })
  return { files, lists, shown, failed }
}

it('lands overlapping lists only from older to newer, whatever order they answer or fail in', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 1, max: 6 }).chain((n) => fc.tuple(fc.shuffledSubarray([...Array(n).keys()], { minLength: n }), fc.array(fc.boolean(), { minLength: n, maxLength: n }))),
      async ([order, fails]) => {
        const { files, lists, shown, failed } = harness()
        files.open('clip')
        for (let i = 0; i < order.length; i++) void files.refresh()
        // List i holds one file, made at time i, so the list it shows names it.
        for (const i of order) await (fails[i] ? lists[i].refuse(`list ${i}`) : lists[i].answer([file(`guide-${i}.html`, i)]))
        // What landed, in order: the number of each list shown or failed.
        const landed = [...shown.map((s) => ({ at: s.at, list: s.files[0].modifiedMs })), ...failed.map((f) => ({ at: f.at, list: Number(f.message.split(' ')[1]) }))]
          .sort((a, b) => a.at - b.at)
          .map((l) => l.list)
        expect(landed).toEqual([...new Set(landed)].sort((a, b) => a - b))
      },
    ),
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

it.each(['answers', 'fails'] as const)('drops a list for a project left, or after the close, when it %s', async (outcome) => {
  const { files, lists, shown, failed } = harness()
  files.open('clip')
  void files.refresh()
  files.open('knob')
  void files.refresh()
  files.close()
  for (const list of lists) await (outcome === 'answers' ? list.answer([file('guide.html', 1)]) : list.refuse('The engine stopped.'))
  expect(lists.map((l) => l.project)).toEqual(['clip', 'knob'])
  expect(shown).toEqual([])
  expect(failed).toEqual([])
})

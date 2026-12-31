import { describe, expect, it } from 'vitest'
import type { ProjectFile } from './api'
import { buildChecks, groupProjectFiles, resolveProjectScreen, shortAnswer } from './projectScreen'
import type { ChatItem } from './transcript'

const file = (rel: string, modifiedMs: number, size = 100): ProjectFile => ({ rel, size, modifiedMs })

describe('resolveProjectScreen', () => {
  it('resolves first-response when nothing is built yet on the Model tab', () => {
    const screen = resolveProjectScreen({
      tab: 'model',
      running: false,
      files: [file('refs/photo.jpg', 1)],
      selected: null,
      printed: false,
      activity: null,
    })
    expect(screen).toEqual({ kind: 'first-response' })
  })

  it('resolves building while a turn runs on the Model tab', () => {
    const model = file('hook.stl', 2)
    const screen = resolveProjectScreen({
      tab: 'model',
      running: true,
      files: [model],
      selected: null,
      printed: false,
      activity: { title: 'Writing model.py' },
    })
    expect(screen).toEqual({ kind: 'building', model, activity: { title: 'Writing model.py' } })
  })

  it('resolves finished result when a model exists without print files', () => {
    const model = file('hook.stl', 2)
    const screen = resolveProjectScreen({
      tab: 'model',
      running: false,
      files: [model],
      selected: null,
      printed: false,
      activity: null,
    })
    expect(screen).toEqual({ kind: 'result', model })
  })

  it('resolves print-ready when print files exist on the Model tab', () => {
    const model = file('hook.stl', 2)
    const print = file('print/hook.3mf', 3)
    const screen = resolveProjectScreen({
      tab: 'model',
      running: false,
      files: [model, print],
      selected: null,
      printed: true,
      activity: null,
    })
    expect(screen).toEqual({ kind: 'print-ready', model, prints: [print], printed: true })
  })

  it('resolves conversation, guide, and files tabs cleanly', () => {
    const model = file('hook.stl', 2)
    const guide = file('guide.html', 3)
    const drawing = file('drawing.png', 4)
    const files = [model, guide, drawing]

    expect(resolveProjectScreen({ tab: 'conversation', running: false, files, selected: null, printed: false, activity: null })).toEqual({
      kind: 'conversation',
      model,
      prints: [],
    })
    expect(resolveProjectScreen({ tab: 'guide', running: false, files, selected: null, printed: false, activity: null })).toEqual({
      kind: 'guide',
      model,
      file: guide,
    })
    expect(resolveProjectScreen({ tab: 'files', running: false, files, selected: null, printed: false, activity: null })).toEqual({
      kind: 'files',
      selected: drawing,
    })
  })
})

describe('buildChecks and shortAnswer', () => {
  it('extracts real checks from m3d check() output and returns empty when none ran', () => {
    const trace = (result: string): ChatItem => ({
      kind: 'trace',
      id: 't1',
      running: false,
      lines: [{ kind: 'tool', id: 'c1', action: 'run', label: 'Ran', doing: 'Running', summary: 'uv run python build/model.py', detail: '', state: 'done', result }],
    })
    expect(buildChecks([{ kind: 'text', text: 'Your hook is ready.' }])).toEqual([])
    expect(
      buildChecks([
        trace('hook  WT yes  NM ok  genus 0  size 92.00 x 54.00 x 40.00  bbox (0,0,0)..(92,54,40)  vol 12345.00\ncheck ok: 1 parts, no unplanned overlap above 1e-6 mm3'),
      ]),
    ).toEqual(['One solid, closed part', 'Checked size 92 × 54 × 40 mm'])
    expect(
      buildChecks([
        trace(
          'base  WT yes  NM ok  genus 0  size 40.00 x 40.00 x 10.00  bbox (0,0,0)..(40,40,10)  vol 1000.00\n' +
            'lid   WT yes  NM ok  genus 0  size 40.00 x 40.00 x 5.00  bbox (0,0,10)..(40,40,15)  vol 500.00\n' +
            'check ok: 2 parts, no unplanned overlap above 1e-6 mm3',
        ),
      ]),
    ).toEqual(['2 solid, closed parts', 'No unplanned overlap between parts'])
  })

  it('takes no checks from an older turn once a newer one built, and keeps them through a turn that only talked', () => {
    const turn = (id: string, result: string): ChatItem[] => [
      { kind: 'user', text: 'Build', images: [], files: [] },
      {
        kind: 'trace',
        id,
        running: false,
        lines: [{ kind: 'tool', id, action: 'run', label: 'Ran', doing: 'Running', summary: 'build/model.py', detail: '', state: 'done', result }],
      },
    ]
    const checked = turn('t1', 'hook  WT yes  NM ok  genus 0  size 10.00 x 20.00 x 30.00\ncheck ok: 1 parts, no unplanned overlap above 1e-6 mm3')
    const talked: ChatItem[] = [{ kind: 'user', text: 'Why PETG?', images: [], files: [] }, { kind: 'text', text: 'It takes heat better.' }]
    expect(buildChecks([...checked, ...talked])).toEqual(['One solid, closed part', 'Checked size 10 × 20 × 30 mm'])
    expect(buildChecks([...checked, ...turn('t2', 'Wrote hook.stl')])).toEqual([])
    expect(buildChecks([...checked, ...turn('t2', 'Wrote hook.stl'), ...talked])).toEqual([])
  })

  it('returns the agent’s latest first paragraph after the last user message', () => {
    expect(shortAnswer([{ kind: 'user', text: 'Make a hook', images: [], files: [] }])).toBeUndefined()
    expect(
      shortAnswer([
        { kind: 'user', text: 'Make a hook', images: [], files: [] },
        { kind: 'text', text: 'It screws under your desk and holds a 36 mm headband.\n\nSecond paragraph.' },
      ]),
    ).toBe('It screws under your desk and holds a 36 mm headband.')
  })
})

describe('groupProjectFiles', () => {
  it('groups files into Model and print, Drawing and guide, and How it was made', () => {
    const groups = groupProjectFiles([
      file('hook.stl', 1),
      file('print/hook.3mf', 2),
      file('drawing.png', 3),
      file('guide.html', 4),
      file('params.json', 5),
      file('build/model.py', 6),
      file('build/preview.png', 7),
      file('refs/headphones.jpg', 8),
    ])
    expect(groups.map((g) => [g.title, g.entries.map((e) => [e.label, e.subtitle])])).toEqual([
      [
        'Model and print',
        [
          ['hook.stl', 'The part'],
          ['print/hook.3mf', 'For Bambu Studio'],
        ],
      ],
      [
        'Drawing and guide',
        [
          ['drawing.png', 'Drawing'],
          ['guide.html', 'Assembly guide'],
        ],
      ],
      [
        'How it was made',
        [
          ['params.json', 'The sizes'],
          ['build/model.py', 'The model, as code'],
          ['build/preview.png', 'What the agent checked'],
          ['refs/headphones.jpg', 'Reference'],
        ],
      ],
    ])
  })
})

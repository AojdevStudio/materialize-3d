import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Project, ProjectStatus } from '../../sidecar/src/protocol'
import { fileUrl, studio, type ProjectFile } from './api'
import { isAgentFile } from '../../sidecar/src/fileKinds'
import { panelFiles } from './files'
import { groupOf, lastActivity, type Group } from './sidebarGroups'

/** The suggestions under the prompt box. A click puts one in the box. */
const SUGGESTIONS = ['A mount or bracket', 'A replacement part', 'A desk organizer', 'Something from a photo']

/** A recent project's state under its title, by its sidebar group. */
const STATE: Record<Group, string> = { working: 'working', ready: '3MF ready', printed: 'printed', drafts: 'draft' }

/** What a recent chip shows once its folder is read: its newest render, and its state, none while its status has not come. */
type Chip = { render: ProjectFile | undefined; line: string | undefined }

/** The newest render in a project's folder: a PNG the agent made. */
function newestRender(files: ProjectFile[]): ProjectFile | undefined {
  return files.filter((f) => isAgentFile(f.rel) && f.rel.toLowerCase().endsWith('.png')).sort((a, b) => b.modifiedMs - a.modifiedMs)[0]
}

type Props = {
  projects: Project[]
  status: Record<string, ProjectStatus>
  /** The prompt box, with Attach, the model picker, and Start. */
  composer: ReactNode
  onSuggest: (text: string) => void
  onOpen: (project: Project) => void
  onError: (message: string) => void
}

/** The start screen: the question, the prompt box, suggestions, and the projects to pick up where the person left off. */
export default function Start({ projects, status, composer, onSuggest, onOpen, onError }: Props) {
  const [chips, setChips] = useState<Partial<Record<string, Chip>>>({})

  const stage = useRef<HTMLDivElement>(null)
  const [places, setPlaces] = useState(2)
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      setPlaces(Math.max(2, Math.min(5, Math.floor(entry.contentRect.width / 256))))
    })
    if (stage.current) observer.observe(stage.current)
    return () => observer.disconnect()
  }, [])

  const recent = [...projects].sort((a, b) => lastActivity(b, status[b.id]) - lastActivity(a, status[a.id])).slice(0, places)
  /**
   * Each recent project's id, when it last changed, and its state as its sidebar group says it, empty while its status
   * has not come. A file a turn writes moves the time on. A change to any of them reads the folder again.
   */
  const reads = recent
    .map((p) => [p.id, lastActivity(p, status[p.id]), status[p.id] === undefined ? '' : STATE[groupOf(status[p.id])]].join('\t'))
    .join('\n')

  // A chip changes only when its folder read lands, so its line never pairs a new status with an old folder, as just
  // after a turn that wrote a guide ends. Only the newest reads land. A read that fails sets its own chip's line from the
  // status and leaves the other chips.
  useEffect(() => {
    let live = true
    for (const read of reads === '' ? [] : reads.split('\n')) {
      const [id, , state] = read.split('\t')
      void studio.files(id).then(
        (files) => {
          const line = state === STATE.drafts && panelFiles(files).guide !== undefined ? 'guide ready' : state
          if (live) setChips((chips) => ({ ...chips, [id]: { render: newestRender(files), line: line === '' ? undefined : line } }))
        },
        (err: unknown) => {
          if (!live) return
          // Only a draft needs its folder, to tell "guide ready" from "draft". Without the folder a draft shows no line,
          // and every other state still comes from its status.
          const line = state === '' || state === STATE.drafts ? undefined : state
          setChips((chips) => ({ ...chips, [id]: { render: chips[id]?.render, line } }))
          onError(String(err))
        },
      )
    }
    return () => {
      live = false
    }
  }, [reads, onError])

  return (
    <div ref={stage} className="start" data-testid="start-screen">
      <h1>What are we making?</h1>
      {composer}
      <div className="chips">
        {SUGGESTIONS.map((s) => (
          <button type="button" key={s} onClick={() => onSuggest(s)}>
            {s}
          </button>
        ))}
      </div>
      {recent.length > 0 && (
        <div className="recent" data-testid="recent">
          <h2>Pick up where you left off</h2>
          {recent.map((p) => {
            const chip = chips[p.id]
            const parts = status[p.id]?.parts ?? 0
            return (
              <button type="button" key={p.id} className="recent-chip" onClick={() => onOpen(p)} data-testid={`recent-${p.id}`}>
                <span className="recent-part">
                  {chip?.render !== undefined && (
                    <span className={chip.render.rel === 'build/preview.png' ? 'part-isometric' : 'part-picture'}>
                      <img src={fileUrl(p.id, chip.render.rel, chip.render.modifiedMs)} alt="" />
                    </span>
                  )}
                </span>
                <span className="recent-text">
                  <span className="recent-title">{p.title}</span>
                  {chip?.line !== undefined && <span className="recent-detail" data-state={chip.line}>{chip.line}</span>}
                  {parts > 0 && <span>{parts} {parts === 1 ? 'part' : 'parts'}</span>}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

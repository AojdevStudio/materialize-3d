import { useCallback, useState, type ReactNode } from 'react'
import type { Project, ProjectStatus } from '../../sidecar/src/protocol'
import DesignTile from './DesignTile'
import { designCategory, designLabels, lastActivity } from './sidebarGroups'

type Props = {
  projects: Project[]
  status: Record<string, ProjectStatus>
  composer: ReactNode
  onOpen: (project: Project) => void
  onNew: () => void
  onError: (message: string) => void
}

export default function Designs({ projects, status, composer, onOpen, onNew, onError }: Props) {
  const [filter, setFilter] = useState('all')
  const [emptyAt, setEmptyAt] = useState<Record<string, number | undefined>>({})
  const onFolder = useCallback((id: string, activity: number, empty: boolean) => {
    const at = empty ? activity : undefined
    setEmptyAt((known) => known[id] === at ? known : { ...known, [id]: at })
  }, [])
  const entries = projects.map((project) => {
    const summary = status[project.id]
    const empty = emptyAt[project.id] === lastActivity(project, summary)
    return { project, empty, group: designCategory(summary, empty) }
  })
  const visible = entries.filter(({ group }) => filter === 'all' || group === filter)
    .sort((a, b) => lastActivity(b.project, status[b.project.id]) - lastActivity(a.project, status[a.project.id]))

  return (
    <section className="start designs-list" aria-label="Designs">
      <div className="design-scroll">
        <div className="design-filters">
          {Object.entries({ all: 'All', ...designLabels, drafts: 'Drafts' }).map(([key, label]) => {
            const count = key === 'all' ? projects.length : entries.filter(({ group }) => group === key).length
            return (
              <button type="button" key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>
                {label} <span>{count}</span>
              </button>
            )
          })}
        </div>
        <div className="design-shelf">
          {visible.map(({ project, empty }) => (
            <DesignTile key={project.id} project={project} status={status[project.id]} empty={empty} onFolder={onFolder} onOpen={onOpen} onError={onError} />
          ))}
          <button type="button" className="recent-chip new-design" aria-label="Room for one more. Start a new design. New project" onClick={onNew}>
            <span className="recent-part"><span className="empty-slot" /></span>
            <span className="recent-text">
              <span className="recent-title">Room for one more</span>
              <span>Start a new design</span>
            </span>
          </button>
        </div>
      </div>
      {composer}
    </section>
  )
}

import { useCallback, useState } from 'react'
import type { Project, ProjectStatus } from '../../sidecar/src/protocol'
import DesignTile from './DesignTile'
import { EmptyLibrary } from './ProblemView'
import { designCategory, designLabels, lastActivity } from './sidebarGroups'
import { SearchIcon } from './TopBar'

type Props = {
  projects: Project[]
  status: Record<string, ProjectStatus>
  focusSearch: boolean
  ready?: boolean
  onOpen: (project: Project) => void
  onNew?: () => void
  onError: (message: string) => void
}

export default function Designs({ projects, status, focusSearch, ready = true, onOpen, onNew, onError }: Props) {
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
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
  const visible = entries.filter(({ group, project }) =>
    (filter === 'all' || group === filter) && project.title.toLowerCase().includes(query),
  ).sort((a, b) => lastActivity(b.project, status[b.project.id]) - lastActivity(a.project, status[a.project.id]))

  if (ready && projects.length === 0 && !focusSearch && onNew) {
    return <EmptyLibrary onNew={onNew} />
  }

  return (
    <section className="library" aria-label="Designs">
      <header>
        <h1>All designs</h1>
        <select aria-label="Design state" value={filter} onChange={e => setFilter(e.target.value)}>
          {Object.entries({ all: 'All states', ...designLabels, drafts: 'Drafts' }).map(([key, label]) => {
            const count = key === 'all' ? projects.length : entries.filter(({ group }) => group === key).length
            return <option key={key} value={key}>{label} ({count})</option>
          })}
        </select>
        <label className="search-field">
          <SearchIcon />
          <input type="search" aria-label="Search designs" placeholder="Search designs" value={search}
            autoFocus={focusSearch} onChange={e => setSearch(e.target.value)}
            onKeyDown={e => { if (e.key === 'Escape') setSearch('') }} />
        </label>
      </header>
      <div className={query ? 'design-results' : 'design-grid'}>
        {query && (
          <div className="result-total" role="status">
            {visible.length} {visible.length === 1 ? 'design' : 'designs'}
          </div>
        )}
        {visible.length === 0 && <p>No projects match.</p>}
        {visible.map(({ project, empty }) => (
          <DesignTile key={project.id} layout="library" query={query} project={project} status={status[project.id]}
            empty={empty} onFolder={onFolder} onOpen={onOpen} onError={onError} />
        ))}
      </div>
    </section>
  )
}

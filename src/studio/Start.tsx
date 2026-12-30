import type { Project, ProjectStatus } from '../../sidecar/src/protocol'
import comb from '../assets/ideas/comb.webp'
import stand from '../assets/ideas/stand.webp'
import planter from '../assets/ideas/planter.webp'
import knob from '../assets/ideas/knob.webp'
import DesignTile from './DesignTile'
import { groupOf, lastActivity } from './sidebarGroups'

const ideas = [
  [comb, 'Keep my desk cables in place'],
  [stand, 'Hold my phone upright'],
  [planter, 'Make a pot for herbs'],
  [knob, 'Replace a broken stove knob'],
]

export function Ideas({ onSuggest }: { onSuggest: (text: string) => void }) {
  return (
    <section className="ideas">
      <h2>Starting ideas</h2>
      {ideas.map(([picture, text]) => (
        <button type="button" key={text} onClick={() => onSuggest(text)}>
          <img src={picture} alt="" />{text}
          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h16m-7-7 7 7-7 7" /></svg>
        </button>
      ))}
    </section>
  )
}

type Props = {
  projects: Project[]
  status: Record<string, ProjectStatus>
  onSuggest: (text: string) => void
  onDesigns: () => void
  onOpen: (project: Project) => void
  onError: (message: string) => void
}

export default function Start({ projects, status, onSuggest, onDesigns, onOpen, onError }: Props) {
  const newest = [...projects].sort((a, b) => lastActivity(b, status[b.id]) - lastActivity(a, status[a.id]))
  const lead = newest.find(p => groupOf(status[p.id]) === 'ready') ?? newest.find(p => status[p.id]?.running) ?? newest[0]
  const recent = newest.filter(p => p !== lead).slice(0, 4)
  return (
    <div className="home" data-testid="start-screen">
      {lead ? (
        <DesignTile key={lead.id} layout="lead" project={lead} status={status[lead.id]} onOpen={onOpen} onError={onError} />
      ) : (
        <div className="first-design">
          <h1>What would you like to make?</h1>
          <Ideas onSuggest={onSuggest} />
        </div>
      )}
      {recent.length > 0 && (
        <section className="recent" data-testid="recent">
          <header>
            <h2>Recent designs</h2>
            <button type="button" onClick={onDesigns}>See all</button>
          </header>
          <div className="recent-row">
            {recent.map(p => (
              <DesignTile key={p.id} layout="recent" project={p} status={status[p.id]} onOpen={onOpen} onError={onError} />
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

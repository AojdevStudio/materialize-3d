import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Project, ProjectStatus } from '../../sidecar/src/protocol'
import DesignTile from './DesignTile'
import { lastActivity } from './sidebarGroups'

/** The suggestions under the prompt box. A click puts one in the box. */
const SUGGESTIONS = ['A mount or bracket', 'A replacement part', 'A desk organizer', 'Something from a photo']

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
          {recent.map((p) => (
            <DesignTile key={p.id} recent project={p} status={status[p.id]} onOpen={onOpen} onError={onError} />
          ))}
        </div>
      )}
    </div>
  )
}

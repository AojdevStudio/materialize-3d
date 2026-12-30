import { useEffect, useRef, useState } from 'react'
import type { Project, ProjectStatus } from '../../sidecar/src/protocol'
import { isAgentFile } from '../../sidecar/src/fileKinds'
import { fileUrl, studio, type ProjectFile } from './api'
import { panelFiles } from './files'
import { designCategory, designLabels, lastActivity } from './sidebarGroups'

const RECENT = { working: 'working', ready: '3MF ready', printed: 'printed', drafts: 'draft', model: designLabels.model }

type Props = {
  project: Project
  status: ProjectStatus | undefined
  recent?: boolean
  current?: boolean
  empty?: boolean
  onFolder?: (id: string, activity: number, empty: boolean) => void
  onOpen: (project: Project) => void
  onError: (message: string) => void
}

type Preview = { render?: ProjectFile; line?: string; emptyAt?: number }

export default function DesignTile({ project, status, recent, current, empty: knownEmpty, onFolder, onOpen, onError }: Props) {
  const { id, title } = project
  const button = useRef<HTMLButtonElement>(null)
  const [preview, setPreview] = useState<Preview>({})
  const activity = lastActivity(project, status)
  const empty = knownEmpty ?? (preview.emptyAt === activity)
  const group = designCategory(status, empty)
  const state = recent ? designCategory(status) : undefined
  const emptyState = recent ? designCategory(status, true) : undefined
  const running = status?.running === true
  const parts = empty && group === 'drafts' ? 0 : status?.parts ?? 0
  const prints = status?.printFiles ?? 0
  const counts = [
    parts > 0 && `${parts} ${parts === 1 ? 'part' : 'parts'}`,
    !recent && prints > 0 && `${prints} ${prints === 1 ? 'print file' : 'print files'}`,
  ].filter(Boolean).join(' · ')

  useEffect(() => {
    let live = true
    const read = () => {
      void studio.files(id).then(
        (files) => {
          if (!live) return
          const render = files.filter((f) => isAgentFile(f.rel) && f.rel.toLowerCase().endsWith('.png')).sort((a, b) => b.modifiedMs - a.modifiedMs)[0]
          const category = files.length ? state : emptyState
          const line = category && (category === 'drafts' && panelFiles(files).guide ? 'guide ready' : RECENT[category])
          setPreview({ render, line, emptyAt: files.length === 0 ? activity : undefined })
          onFolder?.(id, activity, files.length === 0)
        },
        (err: unknown) => {
          if (!live) return
          setPreview(({ render }) => ({ render, line: state && state !== 'drafts' ? RECENT[state] : undefined }))
          onError(String(err))
        },
      )
    }

    // Only read folders near the viewport. A long list can contain hundreds of projects.
    let observer: IntersectionObserver | undefined
    if (!recent && button.current && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(([entry]) => {
        if (!entry.isIntersecting || !live) return
        observer?.disconnect()
        read()
      }, { rootMargin: '300px' })
      observer.observe(button.current)
    } else read()
    return () => {
      live = false
      observer?.disconnect()
    }
  }, [id, recent, activity, running, state, emptyState, onError, onFolder])

  const { render } = preview
  const line = recent ? preview.line : group && designLabels[group]
  return (
    <button type="button" ref={button} className="recent-chip" aria-current={current} onClick={() => onOpen(project)} title={recent ? undefined : title} data-testid={recent ? `recent-${id}` : undefined}>
      <span className="recent-part">
        {render !== undefined && (
          <span className={render.rel === 'build/preview.png' ? 'part-isometric' : 'part-picture'}>
            <img src={fileUrl(id, render.rel, render.modifiedMs)} alt="" />
          </span>
        )}
      </span>
      <span className="recent-text" data-group={group}>
        <span className="recent-title">{title}</span>
        {line !== undefined && <span className="recent-detail" data-state={group === 'model' ? 'ready' : recent ? line : group}><span>{line}</span></span>}
        {counts && <span>{counts}</span>}
      </span>
    </button>
  )
}

import { useEffect, useRef, useState } from 'react'
import type { Project, ProjectStatus } from '../../sidecar/src/protocol'
import { isAgentFile } from '../../sidecar/src/fileKinds'
import { fileUrl, studio, type ProjectFile } from './api'
import { panelFiles } from './files'
import { groupOf, lastActivity, type Group } from './sidebarGroups'

const RECENT: Record<Group, string> = { working: 'working', ready: '3MF ready', printed: 'printed', drafts: 'draft' }

type Props = {
  project: Project
  status: ProjectStatus | undefined
  recent?: boolean
  label?: string
  onOpen: (project: Project) => void
  onError: (message: string) => void
}

type Preview = { render?: ProjectFile; line?: string }

export default function DesignTile({ project, status, recent, label, onOpen, onError }: Props) {
  const { id, title } = project
  const button = useRef<HTMLButtonElement>(null)
  const [preview, setPreview] = useState<Preview>({})
  const group = groupOf(status)
  const state = recent && status ? RECENT[group] : undefined
  const running = status?.running === true
  const activity = lastActivity(project, status)
  const parts = status?.parts ?? 0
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
          const line = state === 'draft' && panelFiles(files).guide !== undefined ? 'guide ready' : state
          setPreview({ render, line })
        },
        (err: unknown) => {
          if (!live) return
          setPreview(({ render }) => ({ render, line: state === 'draft' ? undefined : state }))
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
  }, [id, recent, activity, running, state, onError])

  const { render } = preview
  const line = recent ? preview.line : label
  return (
    <button type="button" ref={button} className="recent-chip" onClick={() => onOpen(project)} title={recent ? undefined : title} data-testid={recent ? `recent-${id}` : undefined}>
      <span className="recent-part">
        {render !== undefined && (
          <span className={render.rel === 'build/preview.png' ? 'part-isometric' : 'part-picture'}>
            <img src={fileUrl(id, render.rel, render.modifiedMs)} alt="" />
          </span>
        )}
      </span>
      <span className="recent-text">
        <span className="recent-title">{title}</span>
        {line !== undefined && <span className="recent-detail" data-state={recent ? line : group}><span>{line}</span></span>}
        {counts && <span>{counts}</span>}
      </span>
    </button>
  )
}

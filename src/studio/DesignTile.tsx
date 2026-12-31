import { useEffect, useRef, useState } from 'react'
import type { Project, ProjectStatus } from '../../sidecar/src/protocol'
import { extensionOf, isAgentFile } from '../../sidecar/src/fileKinds'
import { fileUrl, studio, type ProjectFile } from './api'
import { reporting } from './fileActions'
import { panelFiles, madeBefore } from './files'
import ModelView from './ModelView'
import { duration, filamentWeight } from './PrintFiles'
import { designCategory, designLabels, lastActivity } from './sidebarGroups'

type Props = {
  project: Project
  status: ProjectStatus | undefined
  onOpen: (project: Project) => void
  onError: (message: string) => void
} & (
  | { layout: 'lead' | 'recent' }
  | { layout: 'library'; query: string; empty: boolean; onFolder: (id: string, activity: number, empty: boolean) => void }
)

type Preview = { render?: ProjectFile; model?: ProjectFile; print?: ProjectFile; line?: string; activity?: number }

function highlight(title: string, query: string) {
  if (!query) return title
  const index = title.toLowerCase().indexOf(query)
  if (index === -1) return title
  return <>{title.slice(0, index)}<mark>{title.slice(index, index + query.length)}</mark>{title.slice(index + query.length)}</>
}

export default function DesignTile(props: Props) {
  const { project, status, layout, onOpen, onError } = props
  const { id, title } = project
  const button = useRef<HTMLButtonElement>(null)
  const [preview, setPreview] = useState<Preview>({})
  const [brokenUrl, setBrokenUrl] = useState<string>()
  const [brokenModelUrl, setBrokenModelUrl] = useState<string>()
  const activity = lastActivity(project, status)
  const group = designCategory(status, layout === 'library' && props.empty)
  const state = designCategory(status)
  const onFolder = layout === 'library' ? props.onFolder : undefined
  const home = layout === 'lead' || layout === 'recent'

  useEffect(() => {
    let live = true
    const read = () => {
      void studio.files(id).then(
        (files) => {
          if (!live) return
          const render = files.filter(f => isAgentFile(f.rel) && extensionOf(f.rel) === 'png').sort((a, b) => b.modifiedMs - a.modifiedMs)[0]
          const { model, prints, guide } = panelFiles(files)
          const category = !files.length && state === 'model' ? 'drafts' : state
          const line = category && (category === 'drafts' && guide ? 'Guide ready' : designLabels[category])
          setPreview({ render, line, model, print: prints[0], activity })
          onFolder?.(id, activity, files.length === 0)
        },
        (err: unknown) => {
          if (!live) return
          setPreview(({ render }) => ({ render, line: state && state !== 'drafts' ? designLabels[state] : undefined }))
          onError(String(err))
        },
      )
    }

    let observer: IntersectionObserver | undefined
    if (!home && button.current && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(([entry]) => {
        if (!entry.isIntersecting || !live) return
        observer?.disconnect()
        read()
      })
      observer.observe(button.current)
    } else read()
    return () => {
      live = false
      observer?.disconnect()
    }
  }, [id, home, activity, state, onError, onFolder])

  const { render, model } = preview
  const renderUrl = render && fileUrl(id, render.rel, render.modifiedMs)
  const picture = render && renderUrl && brokenUrl !== renderUrl && (
    <span className={render.rel === 'build/preview.png' ? 'part-isometric' : 'part-picture'}>
      <img src={renderUrl} alt="" onError={() => setBrokenUrl(renderUrl)} />
    </span>
  )
  const settled = preview.activity === activity
  const latest = group === 'ready' && settled ? preview.print : undefined
  // A print file from before the part last changed would print the old part, so it is not offered here.
  const outdated = latest !== undefined && madeBefore(latest, model)
  const print = outdated ? undefined : latest
  const time = print?.print?.printSeconds
  const grams = print?.print?.filamentGrams
  const stamp = time !== undefined && duration(time)
  const weight = grams !== undefined && filamentWeight(grams)
  const open = () => onOpen(project)
  const line = outdated ? 'Print file out of date' : home ? preview.line : group && designLabels[group]

  if (layout === 'lead') {
    const details = [stamp, weight].filter(Boolean).join(' and ')
    const modelUrl = model && fileUrl(id, model.rel, model.modifiedMs)
    const showModel = Boolean(model && modelUrl && brokenModelUrl !== modelUrl)
    const empty = settled && !showModel && !picture
    return (
      <section className="lead-design" aria-label="Featured design">
        <button type="button" className="lead-part" data-empty={empty || undefined} data-testid={`recent-${id}`} onClick={open} aria-label={title}>
          {showModel && model && modelUrl ? (
            <ModelView key={model.modifiedMs + model.rel} url={modelUrl}
              ext={extensionOf(model.rel)} still={{ fallback: picture, onFail: () => setBrokenModelUrl(modelUrl) }} />
          ) : picture}
        </button>
        <div className="lead-info">
          <p>{line}</p>
          <h1>{title}</h1>
          {details && <p className="print-estimate">{details}</p>}
          <div>
            {print && (
              <button type="button" className="action primary" onClick={() => reporting(onError)(studio.openInBambu(id, print.rel))}>
                Open in Bambu Studio
              </button>
            )}
            <button type="button" className={print ? 'action' : 'action primary'} onClick={open}>View design</button>
          </div>
        </div>
      </section>
    )
  }

  const query = layout === 'library' ? props.query : ''
  const detail = [line, !home && stamp, query && weight].filter(Boolean).join(', ')
  return (
    <button type="button" ref={button} className="recent-chip"
      onClick={open} title={title} data-testid={home ? `recent-${id}` : undefined}>
      <span className="recent-part" data-empty={settled && !picture || undefined}>{picture}</span>
      <span className="recent-text" data-group={group}>
        <span className="recent-title">{highlight(title, query)}</span>
        {detail && <span>{detail}</span>}
      </span>
      {query && <svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4l8 8-8 8" /></svg>}
    </button>
  )
}

import { useState } from 'react'
import type { Inspection } from '../studio/modelInspection'
import { Icon, RefreshIcon } from './icons'
import './ViewerTools.css'

function ZoomIcon({ plus = false }: { plus?: boolean }) {
  return (
    <svg viewBox="0 0 20 20" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <circle cx="8.5" cy="8.5" r="6.5" />
      <path d="M13.5 13.5L18 18M5.5 8.5h6" />
      {plus && <path d="M8.5 5.5v6" />}
    </svg>
  )
}

/** `ask` goes back to the message box. A design that takes no message has none. */
export default function ViewerTools({ view, title, ask, print }: {
  view: Inspection
  title: string
  ask?: () => void
  print?: () => void
}) {
  const [sizes, setSizes] = useState(true)
  const angleButton = (angle: Inspection['angle']) => (
    <button type="button" key={angle} aria-pressed={view.angle === angle} onClick={() => view.turn(angle)}>{angle}</button>
  )
  return (
    <>
      <header className="viewer-title">
        <h2>{title}</h2>
        {sizes && view.line && <p aria-live="polite">{view.line}</p>}
      </header>
      <section className="viewer-tools" aria-label="Model tools">
        {view.parts.length > 1 && (
          <div className="viewer-options" role="group" aria-label="Parts">
            <button type="button" aria-pressed={view.part === null} onClick={() => view.select(null)}>
              {view.parts.length === 2 ? 'Both parts' : 'All parts'}
            </button>
            {view.parts.map((name, i) => (
              <button type="button" key={i} aria-pressed={view.part === i} onClick={() => view.select(i)}>{name}</button>
            ))}
          </div>
        )}
        <div className="viewer-options" role="group" aria-label="Angles">
          {angleButton('Turn')}
          {angleButton('Front')}
          {angleButton('Side')}
          {angleButton('Top')}
          {view.line && <button className="viewer-sizes" type="button" aria-pressed={sizes} onClick={() => setSizes(!sizes)}>Sizes</button>}
        </div>
        <p>Drag to turn. Pinch to zoom.{view.square && ` Each square is ${view.square} mm.`}</p>
        <div className="viewer-actions">
          {angleButton('Back')}
          {angleButton('Under')}
          <button type="button" aria-label="Reset view" onClick={() => view.turn('Turn')}><RefreshIcon /></button>
          <button type="button" aria-label="Zoom in" aria-disabled={!view.zoomIn} onClick={view.zoomIn}><ZoomIcon plus /></button>
          <button type="button" aria-label="Zoom out" aria-disabled={!view.zoomOut} onClick={view.zoomOut}><ZoomIcon /></button>
        </div>
        {print && <button type="button" className="viewer-print" onClick={print}>Make print file</button>}
        {ask && <button type="button" className="viewer-change" onClick={ask}>
          <Icon><path d="M3 14a8 8 0 1 1 3 3l-4 1z" /></Icon>
          What should change?
          <span><Icon><path d="M3 10h14m-6-6 6 6-6 6" /></Icon></span>
        </button>}
      </section>
    </>
  )
}

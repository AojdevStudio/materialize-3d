import { useContext } from 'react'
import { DemoBanner } from './DemoGuide'
import { angles, type Inspection } from '../studio/modelInspection'
import { RefreshIcon } from './icons'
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

export default function ViewerTools({ view, title, ask }: { view: Inspection; title: string; ask: () => void }) {
  const demo = useContext(DemoBanner)
  return (
    <>
      <header className="viewer-title">
        <h2>{title}</h2>
        {view.line && <p aria-live="polite">{view.line}</p>}
      </header>
      <section className="viewer-tools" aria-label="Model tools">
        <p>Drag to turn. Pinch to zoom.{view.square && ` Each square is ${view.square} mm.`}</p>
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
          {angles.map((angle) => (
            <button type="button" key={angle} aria-pressed={view.angle === angle} onClick={() => view.turn(angle)}>{angle}</button>
          ))}
        </div>
        <div className="viewer-actions">
          <button type="button" onClick={() => view.turn('Turn')}><RefreshIcon /> Reset view</button>
          <button type="button" aria-disabled={!view.zoomIn} onClick={view.zoomIn}><ZoomIcon plus /> Zoom in</button>
          <button type="button" aria-disabled={!view.zoomOut} onClick={view.zoomOut}><ZoomIcon /> Zoom out</button>
        </div>
        <button type="button" className="primary" onClick={ask}>
          <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
            <path d="M3 14a8 8 0 1 1 3 3l-4 1z" />
          </svg>
          {demo ? 'Return to chat' : 'Ask for a change'}
        </button>
      </section>
    </>
  )
}

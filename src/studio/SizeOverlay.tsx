import type { Size } from '../../sidecar/src/protocol'
import type { ProjectedSizeLine } from './sizeLines'
import { formatMm } from './sizeSession'

export type SizeOverlaySpec = {
  sizes: Size[]
  draft: Record<string, number>
  activeId: string | null
  panelMode: 'closed' | 'single' | 'all'
  rebuilding: boolean
  onPickSize: (id: string) => void
}

type Props = {
  lines: ProjectedSizeLine[]
  panelMode: 'closed' | 'single' | 'all'
  rebuilding: boolean
  onPick: (id: string) => void
}

/**
 * Interactive 3D measurement lines and keyboard-reachable labels projected onto the model stage.
 * Touching a line or its label opens the single-size panel for that measurement.
 */
export default function SizeOverlay({ lines, panelMode, rebuilding, onPick }: Props) {
  const shown =
    panelMode === 'single' ? lines.filter((line) => line.active) : lines

  return (
    <>
      {shown.length > 0 && (
        <svg className="size-overlay-lines" aria-hidden="true">
          {shown.map((line) => {
            const singleActive = panelMode === 'single' && line.active
            const near = line.x1 <= line.x2 ? { x: line.x1, y: line.y1 } : { x: line.x2, y: line.y2 }
            const drawLeader = singleActive && near.x > 24
            return (
              <g
                key={line.id}
                className="size-line-group"
                data-active={line.active ? 'true' : 'false'}
                data-preview={line.previewing ? 'true' : 'false'}
              >
                {drawLeader && (
                  <line
                    className="size-line-leader"
                    x1={0}
                    y1={near.y}
                    x2={near.x}
                    y2={near.y}
                  />
                )}
                <line
                  className="size-line-hit"
                  x1={line.x1}
                  y1={line.y1}
                  x2={line.x2}
                  y2={line.y2}
                  data-testid={`size-line-hit-${line.id}`}
                  onClick={() => onPick(line.id)}
                />
                <line
                  className="size-line-stroke"
                  x1={line.x1}
                  y1={line.y1}
                  x2={line.x2}
                  y2={line.y2}
                />
                {singleActive ? (
                  <>
                    <circle className="size-line-dot" cx={line.x1} cy={line.y1} r={7} />
                    <circle className="size-line-dot" cx={line.x2} cy={line.y2} r={7} />
                  </>
                ) : (
                  <>
                    <line
                      className="size-line-tick"
                      x1={line.x1 - line.tx}
                      y1={line.y1 - line.ty}
                      x2={line.x1 + line.tx}
                      y2={line.y1 + line.ty}
                    />
                    <line
                      className="size-line-tick"
                      x1={line.x2 - line.tx}
                      y1={line.y2 - line.ty}
                      x2={line.x2 + line.tx}
                      y2={line.y2 + line.ty}
                    />
                  </>
                )}
              </g>
            )
          })}
        </svg>
      )}
      {shown.map((line) => (
        <button
          key={line.id}
          type="button"
          className="size-line-pill"
          data-active={line.active ? 'true' : 'false'}
          data-preview={line.previewing ? 'true' : 'false'}
          data-testid={`size-pill-${line.id}`}
          style={{ left: line.mx, top: line.my }}
          aria-label={
            line.previewing
              ? `${line.label}: ${formatMm(line.value)} mm, not built yet. Adjust size`
              : `${line.label}: ${formatMm(line.value)} mm. Adjust size`
          }
          onClick={() => onPick(line.id)}
        >
          <span>{formatMm(line.value)} mm</span>
          {line.previewing && <em className="size-pill-draft">not built</em>}
        </button>
      ))}
      {rebuilding && (
        <div className="size-stage-working" role="status" aria-live="polite" data-testid="size-stage-working">
          <span className="size-spinner" aria-hidden="true" />
          <span>Rebuilding on your Mac… No AI needed</span>
        </div>
      )}
    </>
  )
}

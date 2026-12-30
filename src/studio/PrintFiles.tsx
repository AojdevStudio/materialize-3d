import { useRef, useState } from 'react'
import bambuMark from '../assets/icons/bambulab.svg?raw'
import { studio, type PrintInfo, type ProjectFile } from './api'
import { RevealButton, reporting } from './fileActions'
import { fileName } from './files'
import { useDismiss } from './useDismiss'

type Props = {
  project: string
  /** The project's 3MF files outside `refs/`, newest first. */
  prints: ProjectFile[]
  onError: (message: string) => void
  onPreview?: (rel: string) => void
  previewed?: ProjectFile
  guide?: { onPrinted?: () => void }
}

export const hasSliceEstimate = (file: ProjectFile) => (file.print?.printSeconds ?? 0) > 0

function duration(seconds: number) {
  const minutes = Math.round(seconds / 60)
  if (minutes === 0) return seconds === 0 ? undefined : '1 min'
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return `${rest} min`
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

const filament = (info: PrintInfo) => (info.filaments.length === 0 ? undefined : info.filaments.join(' + '))

function estimates(print?: PrintInfo) {
  const time = print?.printSeconds === undefined ? undefined : duration(print.printSeconds)
  const grams = print?.filamentGrams
  const weight = grams === undefined ? undefined : `${grams < 10 ? grams.toFixed(1) : Math.round(grams)} g`
  return { time, weight }
}

function fileSummary({ rel, print }: ProjectFile): string[] {
  const parts = [fileName(rel)]
  const { time, weight } = estimates(print)
  if (time) parts.push(time)
  if (print && weight) parts.push([weight, filament(print)].filter(Boolean).join(' '))
  return parts
}

function sharedSettings(prints: ProjectFile[]): string[] {
  const shared = (read: (info: PrintInfo) => string | undefined) => {
    const values = new Set(prints.map(({ print }) => print && read(print)))
    return values.size === 1 ? [...values][0] : undefined
  }
  return [
    shared((info) => info.printer),
    shared(filament),
    shared((info) => (info.layerHeightMm === undefined ? undefined : `${info.layerHeightMm.toFixed(2)} mm`)),
  ].filter((part) => part !== undefined)
}

function PrintFacts({ print }: { print: PrintInfo }) {
  const { time, weight } = estimates(print)
  const plastic = filament(print)
  return (
    <>
      {(time || weight) && (
        <div className="print-facts">
          {time && <div><strong>{time}</strong>to print</div>}
          {weight && <div><strong>{weight}</strong>of plastic</div>}
        </div>
      )}
      {(print.printer || plastic || print.layerHeightMm !== undefined) && (
        <dl>
          {print.printer && <div><dt>Printer</dt><dd>{print.printer}</dd></div>}
          {plastic && <div><dt>Plastic</dt><dd>{plastic}</dd></div>}
          {print.layerHeightMm !== undefined && <div><dt>Layers</dt><dd>{print.layerHeightMm.toFixed(2)} mm</dd></div>}
        </dl>
      )}
    </>
  )
}

/** The bar opens the newest print. In a 3MF preview, the settings and both file actions follow that exact file. */
export default function PrintFiles({ project, prints, onError, onPreview, previewed, guide }: Props) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const run = reporting(onError)
  useDismiss(open, box, () => setOpen(false))

  if (prints.length === 0) return null
  const target = previewed ?? prints[0]
  const count = prints.length === 1 ? '1 print file' : `${prints.length} print files`
  const summary = previewed && !prints.every(hasSliceEstimate) ? count : `${count} ready`
  const reveal = <RevealButton project={project} rel={target.rel} onError={onError} />
  const openButton = (
    <div className="print-open" ref={box}>
      {open && (
        <div className="print-menu" role="menu" aria-label="Print files">
          {prints.map((file) => (
            <button
              type="button"
              key={file.rel}
              role="menuitem"
              title={file.rel}
              onClick={() => {
                setOpen(false)
                void run(studio.openInBambu(project, file.rel))
              }}
            >
              {fileName(file.rel)}
            </button>
          ))}
        </div>
      )}
      <button type="button" className="primary" title={target.rel} onClick={() => run(studio.openInBambu(project, target.rel))} data-testid="open-in-bambu">
        <span className="print-mark" aria-hidden="true" dangerouslySetInnerHTML={{ __html: bambuMark }} />
        Open in Bambu Studio
      </button>
      {prints.length > 1 && (
        <button
          type="button"
          className="primary print-pick"
          aria-label="Open another print file"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          data-testid="print-pick"
        >
          <svg viewBox="0 0 16 16" width={12} height={12} aria-hidden="true">
            <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      )}
    </div>
  )
  if (guide) {
    return (
      <section className="print-guide" data-testid="print-files" aria-label="Get it to the printer">
        {target.print && <PrintFacts print={target.print} />}
        {openButton}
        <ol>
          <li><strong>Look at the plate</strong>Check the settings in Bambu Studio.</li>
          {!hasSliceEstimate(target) && <li><strong>Slice plate if needed</strong>Check the preview before printing.</li>}
          <li><strong>Press Print there</strong>The print starts from Bambu Studio.</li>
          {guide.onPrinted && <li><strong>Come back and mark it printed</strong>It moves to Printed.</li>}
        </ol>
        <p><span>{summary}</span> · {target.rel}</p>
        <div className="print-actions">
          {reveal}
          {guide.onPrinted && <button type="button" onClick={guide.onPrinted}>Mark as printed</button>}
        </div>
      </section>
    )
  }
  const line = prints.length === 1 || previewed ? fileSummary(target) : sharedSettings(prints)
  return (
    <footer className="print-files" data-testid="print-files">
      <div className="print-summary">
        <span className="print-count">{summary}</span>
        {onPreview && <button type="button" onClick={() => onPreview(target.rel)}>Preview print file</button>}
        {line.length > 0 && (
          <span className="print-details" data-testid="print-details" title={line.join(' · ')}>
            <span className="print-lead">{line[0]}</span>
            {line.length > 1 && <span className="print-rest">{` · ${line.slice(1).join(' · ')}`}</span>}
          </span>
        )}
      </div>
      {reveal}
      {openButton}
    </footer>
  )
}

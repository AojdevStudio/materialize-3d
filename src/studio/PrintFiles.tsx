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
}

export function duration(seconds: number) {
  const minutes = Math.round(seconds / 60)
  if (minutes === 0) return seconds === 0 ? undefined : '1 min'
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return `${rest} min`
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

const filament = (info: PrintInfo) => (info.filaments.length === 0 ? undefined : info.filaments.join(' + '))

export function filamentWeight(grams: number) {
  return `${grams < 10 ? grams.toFixed(1) : Math.round(grams)} g`
}

function fileSummary({ rel, print }: ProjectFile): string[] {
  const parts = [fileName(rel)]
  const time = print?.printSeconds === undefined ? undefined : duration(print.printSeconds)
  if (time !== undefined) parts.push(time)
  if (print?.filamentGrams !== undefined) {
    parts.push([filamentWeight(print.filamentGrams), filament(print)].filter((part) => part !== undefined).join(' '))
  }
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

/**
 * The print files bar: how many 3MF files the project holds and what they print, Reveal in Finder for the newest, and
 * Open in Bambu Studio for the newest, with a menu to open another when there are several. The app does not talk to
 * the printer.
 */
export default function PrintFiles({ project, prints, onError }: Props) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const run = reporting(onError)
  useDismiss(open, box, () => setOpen(false))

  if (prints.length === 0) return null
  const newest = prints[0]
  const line = prints.length === 1 ? fileSummary(newest) : sharedSettings(prints)
  return (
    <footer className="print-files" data-testid="print-files">
      <div className="print-summary">
        <span className="print-count">{prints.length === 1 ? '1 print file ready' : `${prints.length} print files ready`}</span>
        {line.length > 0 && (
          <span className="print-details" data-testid="print-details" title={line.join(' · ')}>
            <span className="print-lead">{line[0]}</span>
            {line.length > 1 && <span className="print-rest">{` · ${line.slice(1).join(' · ')}`}</span>}
          </span>
        )}
      </div>
      <RevealButton project={project} rel={newest.rel} onError={onError} />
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
        <button type="button" className="primary" title={newest.rel} onClick={() => run(studio.openInBambu(project, newest.rel))} data-testid="open-in-bambu">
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
    </footer>
  )
}

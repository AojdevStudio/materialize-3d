import { useEffect, useState } from 'react'
import { checkSlicer, studio } from './api'
import { slicerRow } from './checkRows'
import { withoutPrinter } from './presetNames'
import { type Choice, type Fitted, fitPrinter, formatQuality, type Offer, PLATE, printerOffer } from './printerFit'
import type { StepProps } from './Setup'
import { savePrinter, useStudio } from './store'

/**
 * Setup's printer step. It shows what Bambu Studio last used when all of it can be saved. Otherwise it shows a pick of
 * every printer the validated Bambu Studio slices for. With no such Bambu Studio nothing can be saved. First setup then
 * passes the step and keeps the saved printer. A step reopened from Settings stays open and says why.
 */
export default function SetupPrinter({ next, back, reopened, startPicking = false }: StepProps & { startPicking?: boolean }) {
  const [shown, setShown] = useState<Offer | null>(null)
  const [picking, setPicking] = useState<Fitted | null>(null)
  const [saving, setSaving] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const [unread, setUnread] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  // The pick starts on the saved printer, so the step waits for the saved state.
  const settingsRead = useStudio((s) => s.settings !== null)

  useEffect(() => {
    const saved = useStudio.getState().settings
    if (saved === null) return
    let current = true
    const lastUsed = studio.bambuLastUsed().catch((err: unknown) => {
      if (current) setUnread(String(err))
      return null
    })
    void checkSlicer()
      .then(async (slicer) => {
        if (slicer.found !== 'ready') {
          if (!current) return
          if (reopened) return setFailed(slicerRow(slicer).detail)
          await next()
          // A save that went through has moved setup on. Still here means it failed, and the window showed why.
          if (current) setFailed('Setup could not move on.')
          return
        }
        const [printers, last] = await Promise.all([studio.printers(), lastUsed])
        if (!current) return
        const first = fitPrinter(printers, { machine: printers[0]?.nozzles[0]?.machine })
        if (first === undefined) return setFailed('Bambu Studio lists no printer to pick.')
        const made = printerOffer(printers, first, last, saved.printer)
        setShown(made)
        if (startPicking || made.confirmable === undefined) setPicking(made.start)
      })
      .catch((err: unknown) => current && setFailed(String(err)))
    return () => {
      current = false
    }
  }, [attempt, reopened, settingsRead])

  const leave = () => {
    setSaving(true)
    void back().finally(() => setSaving(false))
  }

  const save = (choice: Choice) => {
    setSaving(true)
    setRefused(null)
    void savePrinter(choice)
      .then(() => next(), (err: unknown) => setRefused(String(err)))
      .finally(() => setSaving(false))
  }

  if (shown === null) {
    return (
      <>
        <h1 className="setup-step-title">Your printer</h1>
        {failed === null ? (
          <p className="setup-lead">Checking…</p>
        ) : (
          <>
            <p className="setup-hint-box" role="alert">
              {failed}
            </p>
            <div className="setup-actions">
              <button type="button" disabled={saving} onClick={leave}>
                Back
              </button>
              <button
                type="button"
                className="primary"
                disabled={saving}
                onClick={() => {
                  setFailed(null)
                  setUnread(null)
                  setAttempt(attempt + 1)
                }}
              >
                Try again
              </button>
            </div>
          </>
        )}
      </>
    )
  }

  const reason = refused && (
    <p className="setup-hint-box" role="alert">
      {refused}
    </p>
  )

  if (picking === null && shown.confirmable !== undefined) {
    const confirmable = shown.confirmable
    const { choice, printer, nozzle } = confirmable
    const rows = [
      ['Printer', printer.printer],
      ['Nozzle', `${nozzle.nozzle} mm`],
      ['Filament', withoutPrinter(choice.filament)],
      ['Plate', PLATE[choice.plate]],
      ['Quality', formatQuality(choice.process)],
    ]
    return (
      <>
        <h1 className="setup-step-title">Is this your printer?</h1>
        <p className="setup-lead">
          {shown.plateRead
            ? 'Read from the settings you last used in Bambu Studio.'
            : 'Read from the settings you last used in Bambu Studio. The plate is this printer’s default, because Bambu Studio recorded none this printer takes.'}
        </p>
        <dl className="setup-dl" data-testid="printer-found">
          {rows.map(([label, text]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
        {reason}
        <div className="setup-actions">
          <button type="button" disabled={saving} onClick={() => setPicking(confirmable)}>
            Change
          </button>
          <button type="button" className="primary" disabled={saving} onClick={() => save(choice)}>
            Looks right
          </button>
        </div>
      </>
    )
  }

  const current = picking ?? shown.start
  const { choice, printer, nozzle } = current
  const pick = (change: Partial<Choice>) => {
    setRefused(null)
    setPicking(fitPrinter(shown.printers, { ...choice, ...change }) ?? current)
  }
  const pickPrinter = (name: string) => {
    const nozzles = shown.printers.find((entry) => entry.printer === name)?.nozzles ?? []
    const same = nozzles.find((entry) => entry.nozzle === nozzle.nozzle) ?? nozzles.find((entry) => entry.nozzle === '0.4') ?? nozzles[0]
    if (same !== undefined) pick({ machine: same.machine })
  }
  const fields: { label: string; value: string; options: [string, string][]; onChange: (value: string) => void }[] = [
    { label: 'Printer', value: printer.printer, options: shown.printers.map((entry) => [entry.printer, entry.printer]), onChange: pickPrinter },
    { label: 'Nozzle', value: choice.machine, options: printer.nozzles.map((entry) => [entry.machine, `${entry.nozzle} mm`]), onChange: (machine) => pick({ machine }) },
    { label: 'Filament', value: choice.filament, options: nozzle.filaments.map((name) => [name, withoutPrinter(name)]), onChange: (filament) => pick({ filament }) },
    { label: 'Plate', value: choice.plate, options: printer.plates.map((plate) => [plate, PLATE[plate]]), onChange: (plate) => pick({ plate: printer.plates.find((entry) => entry === plate) }) },
    { label: 'Quality', value: choice.process, options: nozzle.processes.map((name) => [name, formatQuality(name)]), onChange: (process) => pick({ process }) },
  ]

  return (
    <>
      <h1 className="setup-step-title">Pick your printer</h1>
      <p className="setup-lead">The agent slices for this printer.</p>
      {unread && <p className="setup-hint-box">Bambu Studio’s last settings could not be read. {unread}</p>}
      <fieldset className="setup-picker-fields" disabled={saving}>
        {fields.map(({ label, value, options, onChange }) => (
          <label key={label} className="setup-field-row">
            <span>{label}</span>
            <select value={value} onChange={(event) => onChange(event.target.value)}>
              {options.map(([option, text]) => (
                <option key={option} value={option}>
                  {text}
                </option>
              ))}
            </select>
          </label>
        ))}
      </fieldset>
      {reason}
      <div className="setup-actions">
        <button type="button" disabled={saving} onClick={() => (startPicking || shown.confirmable === undefined ? leave() : setPicking(null))}>
          Back
        </button>
        <button type="button" className="primary" disabled={saving} onClick={() => save(choice)}>
          Save
        </button>
      </div>
    </>
  )
}

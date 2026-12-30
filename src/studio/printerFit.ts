import type { Plate, Printer } from '../../sidecar/src/protocol'
import type { BambuLastUsed, PrinterChoice } from './api'
import { filamentName, printerAndNozzle, withoutPrinter } from './presetNames'

export type Choice = Required<Printer>
export type Nozzle = PrinterChoice['nozzles'][number]
export type Fitted = { choice: Choice; printer: PrinterChoice; nozzle: Nozzle }

/** `plateRead` is false when Bambu Studio named no plate the printer takes, so the confirm view shows the default. */
export type Offer = { printers: PrinterChoice[]; confirmable: Fitted | undefined; plateRead: boolean; start: Fitted }

export const PLATE: Record<Plate, string> = {
  'Cool Plate': 'Cool Plate',
  'Engineering Plate': 'Engineering Plate',
  'High Temp Plate': 'High Temp Plate',
  'Textured PEI Plate': 'Textured PEI Plate',
  'Supertack Plate': 'SuperTack Plate',
}

export const formatQuality = (process: string) => withoutPrinter(process).replace(/^([\d.]+)mm /, '$1 mm ')

export function fitPrinter(
  printers: PrinterChoice[],
  wanted: { machine: string | null | undefined; process?: string | null; filament?: string | null; plate?: Plate | null },
): Fitted | undefined {
  for (const printer of printers) {
    const nozzle = printer.nozzles.find((entry) => entry.machine === wanted.machine)
    if (nozzle === undefined) continue
    const keep = (name: string | null | undefined, names: string[], otherwise: string) => (name && names.includes(name) ? name : otherwise)
    const choice: Choice = {
      machine: nozzle.machine,
      process: keep(wanted.process, nozzle.processes, nozzle.process),
      filament: keep(wanted.filament, nozzle.filaments, nozzle.filament),
      plate: wanted.plate && printer.plates.includes(wanted.plate) ? wanted.plate : printer.defaultPlate,
    }
    return { choice, printer, nozzle }
  }
  return undefined
}

export function printerOffer(printers: PrinterChoice[], first: Fitted, last: BambuLastUsed | null, saved: Printer): Offer {
  const read = last && { machine: last.machine.system, process: last.process?.system, filament: last.filament?.system, plate: last.plate }
  const fromRead = read ? fitPrinter(printers, read) : undefined
  const confirmable = fromRead && read?.process === fromRead.choice.process && read.filament === fromRead.choice.filament ? fromRead : undefined
  const plateRead = confirmable !== undefined && read?.plate === confirmable.choice.plate
  return { printers, confirmable, plateRead, start: fromRead ?? fitPrinter(printers, saved) ?? first }
}

/** Concise name and subtitle for a printer, as shown on the first-run checklist. */
export function printerHeading(printer: Printer): { name: string; detail: string } {
  const parsed = printerAndNozzle(printer.machine)
  const name = parsed?.[0] ?? printer.machine
  const nozzle = parsed?.[1]
  const filament = filamentName(printer.filament)
  return {
    name,
    detail: nozzle ? `${nozzle} mm nozzle, ${filament}` : filament,
  }
}

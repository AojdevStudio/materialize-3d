import { useEffect, useLayoutEffect, useState } from 'react'
import { modelName } from '../../sidecar/src/offered'
import type { Settings, Toolchain } from '../../sidecar/src/protocol'
import { AGENTS } from './agents'
import { sidecar, type SlicerCheck } from './api'
import { filamentName, printerAndNozzle } from './presetNames'
import type { StepProps } from './Setup'
import { findSlicer, useStudio } from './store'

const CHECKING = 'Checking…'

function agentLine({ model, astra }: Settings): string {
  const agent = AGENTS.find((entry) => entry.provider === model.provider)
  const runs = agent === undefined ? `${modelName(model)}.` : `${agent.name}, ${modelName(model)}.`
  return astra ? `${runs} New chats start with Astra as the helper.` : runs
}

function printerLine({ printer }: Settings): string {
  const parts = printerAndNozzle(printer.machine)
  const machine = parts === undefined ? printer.machine : `${parts[0]}, ${parts[1]} mm`
  return `${machine}, ${filamentName(printer.filament)}`
}

function slicerLine(slicer: SlicerCheck): string {
  switch (slicer.found) {
    case 'ready':
      return 'Bambu Studio'
    case 'other':
      return `Not usable. ${slicer.detail}`
    case 'none':
      return 'Not found. You get guides and STL files, but no 3MF.'
  }
}

function toolsLine(toolchain: Toolchain): string {
  if (toolchain.uv === null) return 'uv is missing.'
  return toolchain.python === null ? `uv ${toolchain.uv}, no Python` : `uv ${toolchain.uv}, Python ${toolchain.python}`
}

export default function SetupReady({ next, onError, signIn }: StepProps) {
  const saved = useStudio((s) => s.settings)
  const slicer = useStudio((s) => s.slicer)
  const [tools, setTools] = useState(CHECKING)

  useEffect(() => {
    let current = true
    void sidecar('setup.tools', {}).then(
      (value) => current && setTools(toolsLine(value)),
      (err: unknown) => current && onError(String(err)),
    )
    return () => {
      current = false
    }
  }, [])

  // Before the screen paints, so it never shows what an earlier look found.
  useLayoutEffect(() => findSlicer(true), [])

  const rows = [
    { id: 'agent', label: 'Agent', text: saved === null ? CHECKING : agentLine(saved) },
    { id: 'slicer', label: 'Slicer', text: slicer === undefined || slicer === 'failed' ? CHECKING : slicerLine(slicer) },
    { id: 'printer', label: 'Printer', text: saved === null ? CHECKING : printerLine(saved) },
    { id: 'tools', label: 'Build tools', text: tools },
  ]

  return (
    <>
      <h1 className="setup-step-title">You’re set up</h1>
      <p className="setup-lead">Change any of this later in Settings.</p>
      <dl className="setup-dl">
        {rows.map(({ id, label, text }) => (
          <div key={id} data-testid={`ready-${id}`}>
            <dt>{label}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
      {signIn}
      <div className="setup-actions">
        <button type="button" className="primary" onClick={() => void next()}>
          Start a project
        </button>
      </div>
    </>
  )
}

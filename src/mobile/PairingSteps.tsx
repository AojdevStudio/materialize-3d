import type { ReactNode } from 'react'

const steps = [
  ['Connect both devices', 'Tailscale links them privately. Sign in to the same account on both.'],
  ['Open Materialize 3D on your Mac', 'In Settings, select Phone and tablet. Look for Pair a device.'],
  ['Find the square code', 'It works once for 5 minutes. Choose New code if it has expired.'],
]
const help = [
  ['Check your Mac', 'Open Materialize 3D on a Mac with Apple silicon. Leave it open.'],
  ['Install Tailscale on both devices', 'Get it from the App Store and sign in on both devices with the same account.'],
  ['Let this device reach your Mac', 'If Pair a device shows a line to run, copy it into Terminal on your Mac and press Return. This one-time step lets devices on your Tailscale network reach Materialize 3D. Go back and choose Check again.'],
  ['Still no code?', 'Quit Materialize 3D on your Mac, then open it again.'],
]

export default function PairingSteps({ helpButton, note }: { helpButton?: ReactNode; note?: ReactNode }) {
  return (
    <div className="pair-steps">
      <h1 tabIndex={-1}>{helpButton ? 'Show the pairing code' : 'Can’t see a code?'}</h1>
      {note}
      <ol role="list">
        {(helpButton ? steps : help).map(([label, detail], index) => (
          <li key={label}>
            <span aria-hidden>{index + 1}</span>
            <div><strong>{label}</strong><p>{detail}</p></div>
          </li>
        ))}
      </ol>
      {helpButton}
    </div>
  )
}

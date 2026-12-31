import type { Waiting } from '../../sidecar/src/protocol'
import { AGENTS } from './agents'
import { sidecar } from './api'
import type { SetupCause } from './sendGate'

const agentName = (provider: string, fallback: string) =>
  AGENTS.find((agent) => agent.provider === provider)?.name ?? fallback

/**
 * Clean isometric CAD wireframe placeholder (a simple rounded bracket/block, never any excluded photo).
 * Adapts to light and dark themes through currentColor.
 */
export function WireframePart({ className }: { className?: string }) {
  return (
    <svg className={className ? `wireframe-part ${className}` : 'wireframe-part'} viewBox="0 0 360 280" fill="none" aria-hidden="true">
      <g stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round">
        {/* Top plate outer loop */}
        <path d="M56 76 L184 34 L304 68 L176 110 Z" opacity="0.55" />
        <path d="M56 76 L56 92 L176 126 L304 84 L304 68" opacity="0.45" />
        <path d="M176 110 L176 126" opacity="0.45" />
        {/* Mounting holes */}
        <ellipse cx="132" cy="72" rx="13" ry="6" opacity="0.45" />
        <ellipse cx="228" cy="76" rx="13" ry="6" opacity="0.45" />
        {/* Vertical stem and cradle */}
        <path d="M132 114 L132 204 C132 232 174 246 212 234 L252 220 C268 214 276 198 276 178 L276 138 L254 146 L254 182 C254 196 244 206 230 211 L202 220 C176 228 156 218 156 196 L156 120" opacity="0.5" />
        <path d="M156 120 L198 106 L198 182 C198 194 208 200 222 195 L254 184" opacity="0.32" />
        <path d="M132 114 L174 100 L198 106" opacity="0.3" />
        <path d="M254 146 L276 138 L294 144 L294 184 C294 206 282 226 262 233 L218 248 C172 263 132 246 132 204" opacity="0.35" />
        {/* Subtle internal grid lines */}
        <path d="M132 156 L156 163 M132 184 L156 191 M156 163 L198 149 M156 191 L198 177" opacity="0.22" />
      </g>
    </svg>
  )
}

export function SignedOutProblem({
  cause,
  onFix,
  inline = false,
}: {
  cause: Extract<SetupCause, { kind: 'login' | 'turn-login' }>
  onFix: () => void
  /** Sits under another heading, as the missing slicer does. */
  inline?: boolean
}) {
  const name = agentName(cause.provider, cause.name)
  return (
    <div className={inline ? 'problem-block problem-inline' : 'problem-block'} role="status" data-testid="setup-needed">
      <h2>You’re signed out of {name}</h2>
      <p>
        {cause.kind === 'turn-login'
          ? 'Your chats are saved, and the message picks up where it stopped.'
          : 'Your chats are saved. Log in to keep working.'}
      </p>
      <div className="problem-actions">
        <button type="button" className="action primary" onClick={onFix}>
          Log in to {name}
        </button>
      </div>
    </div>
  )
}

export function StoppedBuildProblem({
  project,
  waiting,
  onSeeWorkLog,
  onError,
}: {
  project: string
  waiting: Extract<Waiting, { kind: 'error' }>
  onSeeWorkLog?: () => void
  onError: (message: string) => void
}) {
  return (
    <div className="problem-block" role="status" data-testid="waiting">
      <h2>The build stopped</h2>
      <p>{waiting.detail}</p>
      <div className="problem-actions">
        <button
          type="button"
          className="action primary"
          onClick={() => void sidecar('chat.retry', { project }).catch((err: unknown) => onError(String(err)))}
        >
          {waiting.fix}
        </button>
        {onSeeWorkLog && (
          <button type="button" className="action" onClick={onSeeWorkLog}>
            See work log
          </button>
        )}
      </div>
    </div>
  )
}

export function NoSlicerProblem({ onFix }: { onFix: () => void }) {
  return (
    <div className="problem-block problem-inline" role="status" data-testid="setup-needed">
      <h2>No slicer found</h2>
      <p>You can still design parts, but you won’t get print-ready 3MF files.</p>
      <div className="problem-actions">
        <button type="button" className="action primary" onClick={onFix}>
          Fix in setup
        </button>
      </div>
    </div>
  )
}

export function EmptyLibrary({ onNew }: { onNew: () => void }) {
  return (
    <section className="empty-library" aria-label="Designs">
      <div className="empty-library-copy">
        <h1>Nothing here yet</h1>
        <p>What you make is kept here. Start by describing something in your own words.</p>
        <div className="problem-actions">
          <button type="button" className="action primary" onClick={onNew}>
            New design
          </button>
        </div>
      </div>
      <div className="empty-library-art">
        <WireframePart />
      </div>
    </section>
  )
}

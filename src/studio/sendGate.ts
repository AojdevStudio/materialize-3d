import type { ModelChoice, Need, Setup, Waiting } from '../../sidecar/src/protocol'

/** A turn that stopped until the person signs in to its provider again: the saved sign-in was refused, or is gone. */
type TurnLogin = { kind: 'turn-login'; provider: string; name: string }

/** What keeps the next message from going out: a finding of the send check, or the sign-in a waiting turn needs. */
type Blocker = Need | TurnLogin

/** Why setup is needed again. A missing slicer leaves Send on. */
export type SetupCause = Blocker | { kind: 'slicer' }

/** What the window knows that decides whether the next message can go out. */
export type GateState = {
  /** The saved setup state. Null until the first saved state arrives. */
  setup: Setup | null
  /** The send check's findings for the open screen. Null until the check answers. */
  needs: Need[] | null
  /**
   * What the start screen's engine pick still needs, beside `needs`. It keeps Send off but asks for no setup, as picking
   * the other engine clears it. Null until checked, and empty in a chat, whose own engine `needs` covers.
   */
  engineNeeds: Need[] | null
  /** Why the open chat's turn stopped, if it did. */
  waiting: Waiting | null
  /** The lead the next message goes to. */
  lead: ModelChoice | null
  /** Whether Bambu Studio was found. Null until the look answers. */
  slicerFound: boolean | null
  /** Whether the person went on in setup without a slicer. */
  wentOnInSetup: boolean
  /** Whether the model list has any model to offer. */
  modelsListed: boolean
}

/** What the window shows and allows for the next message. */
export type SendGate = {
  /** Send waits for the saved state, which says whether setup is done, for the check, and for no blocker. */
  ready: boolean
  /** What the composer says while a blocker keeps Send off. */
  locked: string | undefined
  /** Why setup is needed again, for the banner over the chat. */
  banner: SetupCause | undefined
  /** The provider a waiting turn needs a new sign-in to. */
  refused: string | undefined
  /** Whether the Lead picker is offered. */
  offerLead: boolean
}

function lockedText(blocker: Blocker): string {
  switch (blocker.kind) {
    case 'login':
    case 'turn-login':
      return 'Log in to an agent to send'
    case 'uv':
      return 'Install uv to send'
    case 'python':
      return 'Install Python to send'
    case 'model':
      return 'Choose a model to send'
    // The Blender engine's needs each say their one fix, as the sidecar found it: Blender to install, or the app to
    // open again or install again.
    case 'blender':
    case 'blender-server':
    case 'blender-bridge':
      return blocker.fix
  }
}

/**
 * Decides whether the next message can go out, and what the window says about it. The send check's first finding wins.
 * A turn that waits for a sign-in blocks the next message only when that message goes to the same provider, but it
 * still asks for setup either way. A missing slicer asks for setup until the person went on without it, and leaves Send on.
 */
export function sendGate({ setup, needs, engineNeeds, waiting, lead, slicerFound, wentOnInSetup, modelsListed }: GateState): SendGate {
  const turnLogin: TurnLogin | undefined = waiting?.kind === 'login' ? { kind: 'turn-login', provider: waiting.provider, name: waiting.name } : undefined
  const blocker: Blocker | undefined = needs?.[0] ?? (turnLogin !== undefined && turnLogin.provider === lead?.provider ? turnLogin : undefined)
  const locker = blocker ?? engineNeeds?.[0]
  return {
    ready: setup?.done === true && needs !== null && engineNeeds !== null && locker === undefined,
    locked: locker === undefined ? undefined : lockedText(locker),
    banner: blocker ?? turnLogin ?? (slicerFound === false && !wentOnInSetup ? { kind: 'slicer' } : undefined),
    refused: turnLogin?.provider,
    // A blocked chat with no model list has no lead to offer.
    offerLead: blocker === undefined || modelsListed,
  }
}

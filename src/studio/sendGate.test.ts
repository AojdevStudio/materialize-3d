import { describe, expect, it } from 'vitest'
import type { Need, Waiting } from '../../sidecar/src/protocol'
import { type GateState, type SendGate, sendGate } from './sendGate'

const claude = { provider: 'anthropic', modelId: 'claude-opus-5-5' }
const login: Need = { kind: 'login', provider: 'anthropic', name: 'Anthropic', fix: 'Sign in to Anthropic before you send.' }
const uv: Need = { kind: 'uv', fix: 'Install uv.' }
const python: Need = { kind: 'python', fix: 'Install Python.' }
const model: Need = { kind: 'model', fix: 'Choose a model from Anthropic, OpenAI Codex. The app does not offer faux.' }
const waitsForClaude: Waiting = { kind: 'login', provider: 'anthropic', name: 'Anthropic', fix: 'Sign in again.' }
const waitsForChatGpt: Waiting = { kind: 'login', provider: 'openai-codex', name: 'OpenAI Codex', fix: 'Sign in again.' }
const turnLogin = (provider: string, name: string) => ({ kind: 'turn-login', provider, name }) as const

const blender: Need = { kind: 'blender', fix: 'Blender not found. Install Blender 4.2 or newer from blender.org, then check again.' }

const fine: GateState = {
  setup: { step: 'ready', done: true },
  needs: [],
  engineNeeds: [],
  waiting: null,
  lead: claude,
  slicerFound: true,
  wentOnInSetup: false,
  modelsListed: true,
}
const open: SendGate = { ready: true, locked: undefined, banner: undefined, refused: undefined, offerLead: true }

const cases: [string, Partial<GateState>, Partial<SendGate>][] = [
  ['lets Send go when setup is done and the check found nothing', {}, {}],
  ['waits for the first saved state', { setup: null }, { ready: false }],
  ['waits while setup is not done', { setup: { step: 'check', done: false } }, { ready: false }],
  ['waits for the check to answer, with no banner', { needs: null }, { ready: false }],
  ['blocks on a logged-out provider', { needs: [login] }, { ready: false, locked: 'Log in to an agent to send', banner: login }],
  ['blocks on uv', { needs: [uv] }, { ready: false, locked: 'Install uv to send', banner: uv }],
  ['blocks on Python', { needs: [python] }, { ready: false, locked: 'Install Python to send', banner: python }],
  ['blocks on a model the app does not offer', { needs: [model] }, { ready: false, locked: 'Choose a model to send', banner: model }],
  ["names the check's first finding", { needs: [uv, python] }, { ready: false, locked: 'Install uv to send', banner: uv }],
  [
    'blocks on a waiting sign-in when the next message goes to the same provider',
    { waiting: waitsForClaude },
    { ready: false, locked: 'Log in to an agent to send', banner: turnLogin('anthropic', 'Anthropic'), refused: 'anthropic' },
  ],
  [
    'leaves Send on when the next message goes to another provider, but still asks for the sign-in',
    { waiting: waitsForChatGpt },
    { banner: turnLogin('openai-codex', 'OpenAI Codex'), refused: 'openai-codex' },
  ],
  [
    "puts the check's finding before a waiting sign-in",
    { needs: [uv], waiting: waitsForClaude },
    { ready: false, locked: 'Install uv to send', banner: uv, refused: 'anthropic' },
  ],
  [
    'puts a waiting sign-in before a missing slicer, even when it does not block',
    { waiting: waitsForChatGpt, slicerFound: false },
    { banner: turnLogin('openai-codex', 'OpenAI Codex'), refused: 'openai-codex' },
  ],
  ['ignores a turn that stopped on an error', { waiting: { kind: 'error', detail: 'Overloaded.', fix: 'Retry' } }, {}],
  ['asks for setup when no slicer was found, and leaves Send on', { slicerFound: false }, { banner: { kind: 'slicer' } }],
  ['stays quiet about a slicer setup went on without', { slicerFound: false, wentOnInSetup: true }, {}],
  ['stays quiet while the look for a slicer has not answered', { slicerFound: null }, {}],
  ['puts a blocker before a missing slicer', { needs: [python], slicerFound: false }, { ready: false, locked: 'Install Python to send', banner: python }],
  [
    'offers no Lead picker when blocked and no model is listed',
    { needs: [model], modelsListed: false },
    { ready: false, locked: 'Choose a model to send', banner: model, offerLead: false },
  ],
  ['offers the Lead picker when nothing blocks, even with no model listed', { modelsListed: false }, {}],
  ["waits for the start screen engine's check, with no banner", { engineNeeds: null }, { ready: false }],
  ["locks on the start screen engine's need, and asks for no setup", { engineNeeds: [blender] }, { ready: false, locked: 'Install Blender to send' }],
  ["puts the check's finding before the engine's need", { needs: [uv], engineNeeds: [blender] }, { ready: false, locked: 'Install uv to send', banner: uv }],
]

describe('sendGate', () => {
  it.each(cases)('%s', (_name, state, gate) => {
    expect(sendGate({ ...fine, ...state })).toEqual({ ...open, ...gate })
  })
})

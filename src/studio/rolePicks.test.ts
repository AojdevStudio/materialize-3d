// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/core', async () => (await import('./sidecarMock')).tauriCore())
vi.mock('@tauri-apps/api/event', async () => (await import('./sidecarMock')).tauriEvent())

import { type Project, type SentRoles, type Settings, START } from '../../sidecar/src/protocol'
import { chosenRoles, createRolePicks } from './rolePicks'
import { made, mockSidecar, projectA, resetSidecar, settings, sidecarCalls, type Params } from './sidecarMock'
import { useStudio } from './store'

afterEach(() => {
  resetSidecar()
  useStudio.setState({ current: null, projects: [], settings: null, models: [] })
})

const sonnet = { provider: 'anthropic', modelId: 'claude-sonnet-5-5' }
const astra = { provider: 'openai-codex', modelId: 'gpt-6-astra' }
/** The model list, as the sidecar offers it to both roles. */
const models = [
  { provider: 'anthropic', modelId: 'claude-opus-5-5', name: 'Opus 5.5', description: '' },
  { ...sonnet, name: 'Sonnet 5.5', description: '' },
]
const astraOption = { ...astra, name: 'Astra', description: '', defaultHelper: true }
const withAstra = (astra: boolean): Settings => ({ ...settings, thinking: 'high', astra })

/** Lets the saves and answers already settled run on. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** Each save of a helper, held until the test answers it as the sidecar would, or fails it. */
function heldHelperSaves() {
  const saves: { answer: () => void; fail: () => void }[] = []
  mockSidecar(
    { 'projects.setHelper': (_: Params, real) => new Promise((resolve, reject) => saves.push({ answer: () => resolve(real()), fail: () => reject(new Error('lost')) })) },
    [projectA],
  )
  return saves
}

/** A send the test answers, with the pair it carried. */
function heldSend() {
  const sent: SentRoles[] = []
  let answer: (project: Project | undefined) => void = () => {}
  const send = (pair: SentRoles) => {
    sent.push(pair)
    return new Promise<Project | undefined>((resolve) => (answer = resolve))
  }
  return { send, sent, answer: (project: Project | undefined) => answer(project) }
}

const shown = (rolePicks: ReturnType<typeof createRolePicks>) => chosenRoles(rolePicks.state.getState(), useStudio.getState())
const helperSaves = () => sidecarCalls('projects.setHelper').map((call) => call.model)

it('saves two picks of one role in the order they were made, and shows the newest throughout', async () => {
  const saves = heldHelperSaves()
  useStudio.setState({ current: projectA, projects: [projectA] })
  const rolePicks = createRolePicks()
  rolePicks.pickHelper(sonnet)
  rolePicks.pickHelper(null)
  expect(shown(rolePicks).helper).toBe(null)
  await settle()
  expect(helperSaves()).toEqual([sonnet])
  saves[0].answer()
  await settle()
  // The older save went through, and the newer pick still shows over the role it saved.
  expect(shown(rolePicks).helper).toBe(null)
  expect(helperSaves()).toEqual([sonnet, null])
})

it('shows the saved role again once the newest pick fails to save', async () => {
  const saves = heldHelperSaves()
  useStudio.setState({ current: { ...projectA, helper: sonnet }, projects: [{ ...projectA, helper: sonnet }] })
  const rolePicks = createRolePicks()
  rolePicks.pickHelper(null)
  expect(shown(rolePicks).helper).toBe(null)
  await settle()
  saves[0].fail()
  await settle()
  expect(shown(rolePicks).helper).toEqual(sonnet)
  expect(useStudio.getState().error).toBe('Error: lost')
})

it('sends only the picks not yet saved, and saves a pick made after Send once the send answered', async () => {
  const saves = heldHelperSaves()
  useStudio.setState({ current: projectA, projects: [projectA] })
  const rolePicks = createRolePicks()
  rolePicks.pickHelper(sonnet)
  const first = heldSend()
  rolePicks.send(first.send)
  expect(first.sent).toEqual([{ helper: sonnet }])

  await settle()
  saves[0].answer()
  await settle()
  const second = heldSend()
  rolePicks.send(second.send)
  expect(second.sent).toEqual([{}])

  rolePicks.pickHelper(null)
  await settle()
  expect(helperSaves()).toEqual([sonnet])
  first.answer(projectA)
  second.answer(projectA)
  await settle()
  expect(helperSaves()).toEqual([sonnet, null])
})

it("sends a start screen helper pick with its send, then shows the default again unless the person picked while it went", async () => {
  mockSidecar()
  useStudio.setState({ settings: withAstra(true), models: [...models, astraOption] })
  const rolePicks = createRolePicks()
  expect(shown(rolePicks).helper).toEqual(astra)

  rolePicks.pickHelper(null)
  const first = heldSend()
  rolePicks.send(first.send)
  expect(first.sent).toEqual([{ helper: null }])
  first.answer(made)
  await settle()
  expect(shown(rolePicks).helper).toEqual(astra)

  rolePicks.pickHelper(null)
  const second = heldSend()
  rolePicks.send(second.send)
  rolePicks.pickHelper(sonnet)
  second.answer(made)
  await settle()
  expect(shown(rolePicks).helper).toEqual(sonnet)
  // A start screen helper is saved only by the send it goes with.
  expect(helperSaves()).toEqual([])
})

it("saves a pick for an imported project whose id is the start screen's key", async () => {
  mockSidecar({}, [{ ...projectA, id: START }])
  useStudio.setState({ current: { ...projectA, id: START }, projects: [{ ...projectA, id: START }] })
  const rolePicks = createRolePicks()
  rolePicks.pickLead(sonnet)
  rolePicks.pickHelper(null)
  await settle()
  expect(sidecarCalls('projects.setLead')).toEqual([{ project: START, model: sonnet }])
  expect(helperSaves()).toEqual([null])
  expect(sidecarCalls('settings.set')).toEqual([])
})

it('quits only once every pick is saved, picks made while it waits included, and calls it off when one fails', async () => {
  const saves = heldHelperSaves()
  useStudio.setState({ current: projectA, projects: [projectA] })
  const rolePicks = createRolePicks()
  const draftRounds: number[] = []
  const saveDrafts = () => Promise.resolve(void draftRounds.push(helperSaves().length))
  rolePicks.pickHelper(sonnet)
  let quit = false
  void rolePicks.quit(saveDrafts).then(() => (quit = true))
  rolePicks.pickHelper(null)
  await settle()
  saves[0].answer()
  await settle()
  expect(quit).toBe(false)
  saves[1].answer()
  await settle()
  expect(quit).toBe(true)
  expect(draftRounds[draftRounds.length - 1]).toBe(2)

  rolePicks.pickHelper(sonnet)
  const failing = rolePicks.quit(saveDrafts)
  await settle()
  saves[2].fail()
  await expect(failing).rejects.toThrow('a role pick could not be saved')
})

it.each([
  { case: 'the Astra setting off', astraOn: false, offered: [...models, astraOption], helper: null },
  { case: 'no model list yet', astraOn: true, offered: [], helper: 'default' },
  { case: 'Astra offered', astraOn: true, offered: [...models, astraOption], helper: astra },
  { case: 'no sign-in to Astra', astraOn: true, offered: models, helper: null },
])("defaults the start screen's helper with $case", ({ astraOn, offered, helper }) => {
  const saved = { current: null, projects: [], settings: withAstra(astraOn), models: offered }
  expect(chosenRoles({ shown: {}, startHelper: null }, saved)).toEqual({ lead: settings.model, helper })
  // An open chat shows its own roles, whatever the start screen's default.
  const chat = { ...projectA, model: sonnet, helper: null }
  expect(chosenRoles({ shown: {}, startHelper: null }, { ...saved, current: chat, projects: [chat] })).toEqual({ lead: sonnet, helper: null })
})

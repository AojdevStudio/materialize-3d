import { useState } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { CATALOG } from '../../sidecar/src/offered'
import { type ModelChoice, type ModelOption, type Project, type SentRoles, type Settings, START } from '../../sidecar/src/protocol'
import { sidecar } from './api'
import { checkReady, saveSettings, setError, takeProject, useStudio } from './store'

/** A role picked here, with its place in the order of picks, shown until its own save went through. */
type ShownPick = { model: ModelChoice | null; seq: number }
type ShownPicks = { lead?: ShownPick & { model: ModelChoice }; helper?: ShownPick }

/**
 * The picks shown before their saves went through, by project id, or `START` for the start screen's lead, and the
 * helper the next start screen send gives its project once the person picked one there.
 */
export type RolePicksState = { shown: Record<string, ShownPicks>; startHelper: { pick: ModelChoice | null } | null }

/** What the pickers show, read from the picks and the window's store. */
type Saved = { current: Project | null; projects: Project[]; settings: Settings | null; models: ModelOption[] }

/**
 * The roles the pickers show. A pick shows at once, while project events only update the saved roles under it, so an
 * older save never decides what shows. Once the save of the newest pick of a role went through, or failed, the saved
 * role shows again. The lead is the open project's own model, or the default for one from before the picker, and on the
 * start screen the default. The start screen's helper, until the person picks one there, is the newest Astra offered
 * while the Astra setting is on, or none: `default` while the model list has not said which.
 */
export function chosenRoles({ shown, startHelper }: RolePicksState, { current, projects, settings, models }: Saved) {
  const picked = shown[current?.id ?? START]
  const project = current ? projects.find((p) => p.id === current.id) : undefined
  const lead: ModelChoice | null = picked?.lead?.model ?? project?.model ?? settings?.model ?? null
  const helperFamily = CATALOG.families[CATALOG.helper]
  const astra = models.find((m) => m.provider === helperFamily?.provider && helperFamily.versions.some((v) => v.modelId === m.modelId))
  // With the Astra setting on, the default is Astra while the person is signed in to it, which only the model list says.
  const defaultHelper = settings?.astra !== true ? null : models.length === 0 ? 'default' : astra === undefined ? null : { provider: astra.provider, modelId: astra.modelId }
  const helper: ModelChoice | null | 'default' =
    picked?.helper !== undefined ? picked.helper.model : current ? (project?.helper ?? null) : startHelper === null ? defaultHelper : startHelper.pick
  return { lead, helper }
}

/**
 * The window's lead and helper picks. A pick shows at once and saves in the background, after the saves of earlier
 * picks and after any send pressed before it was answered. A send never waits for them: it carries the picks whose save
 * it has not heard back from (#373). The open screen is the one the window's store has open.
 */
export function createRolePicks() {
  const state = createStore<RolePicksState>()(() => ({ shown: {}, startHelper: null }))
  /** The saves of the picks, one after another in the order they were made, so two picks of one role land in that order. */
  let saves: Promise<unknown> = Promise.resolve()
  let failedSaves = 0
  let pickCount = 0

  /** The open project. None on the start screen, which an imported project's id can never stand for, even `START`'s. */
  const openProject = () => useStudio.getState().current?.id

  const pick = (key: string, role: keyof ShownPicks, model: ModelChoice | null, save: () => Promise<unknown>) => {
    pickCount += 1
    const seq = pickCount
    // Only this pick goes, and only while no newer pick of the role took its place.
    const drop = () =>
      state.setState(({ shown }) => (shown[key]?.[role]?.seq === seq ? { shown: { ...shown, [key]: { ...shown[key], [role]: undefined } } } : {}))
    state.setState(({ shown }) => ({ shown: { ...shown, [key]: { ...shown[key], [role]: { model, seq } } } }))
    saves = saves.then(save).then(drop, (err: unknown) => {
      failedSaves += 1
      setError(String(err))
      drop()
    })
  }

  return {
    state,

    /**
     * A pick of the open project's lead, or on the start screen the default the next project takes. The check runs
     * again then, as the new model's provider may differ.
     */
    pickLead: (model: ModelChoice) => {
      const project = openProject()
      if (project === undefined) pick(START, 'lead', model, () => saveSettings({ model }).then(() => checkReady()))
      else pick(project, 'lead', model, () => sidecar('projects.setLead', { project, model }).then(takeProject))
    },

    /** A pick of the open project's helper. On the start screen it is the helper the next project starts with. */
    pickHelper: (model: ModelChoice | null) => {
      const project = openProject()
      if (project === undefined) state.setState({ startHelper: { pick: model } })
      else pick(project, 'helper', model, () => sidecar('projects.setHelper', { project, model }).then(takeProject))
    },

    /**
     * Sends the open screen with the roles it carries: only those picked here and not yet saved. The sidecar takes every
     * other role from what is saved when it accepts the turn, which the window may not have heard yet, as after a
     * restart. A helper picked on the start screen is saved only by the send, so it always goes with it.
     */
    send: (send: (pair: SentRoles) => Promise<Project | undefined>) => {
      const project = openProject()
      const { shown, startHelper } = state.getState()
      const picked = shown[project ?? START]
      const helper = project !== undefined ? picked?.helper : startHelper === null ? undefined : { model: startHelper.pick }
      const sent = send({ ...(picked?.lead === undefined ? {} : { lead: picked.lead.model }), ...(helper === undefined ? {} : { helper: helper.model }) })
      // A pick made from now on saves once the sidecar answered this send, which it does after it accepted the turn, so
      // the pick goes to the next message and never to this one. The calls themselves can reach it in any order.
      saves = saves.then(() => sent)
      if (project === undefined)
        void sent.then((project) => {
          // A helper picked while this send was on its way is the next chat's, so only the choice it carried resets.
          if (project !== undefined) state.setState((now) => (now.startHelper === startHelper ? { startHelper: null } : {}))
        })
    },

    /**
     * A quit: the role saves, then the drafts, again until a round in which no role save joined, so neither a pick nor
     * text made while it waited is left behind. A role save that failed since the quit began calls it off.
     */
    quit: async (saveDrafts: () => Promise<void>) => {
      const failed = failedSaves
      for (let waited: unknown; waited !== saves; ) {
        waited = saves
        await waited
        if (failedSaves !== failed) throw new Error('a role pick could not be saved')
        await saveDrafts()
      }
    },
  }
}

/** The window's role picks while it is open, with the lead and helper its pickers show. */
export function useRolePicks() {
  const [rolePicks] = useState(createRolePicks)
  const picks = useStore(rolePicks.state)
  const current = useStudio((s) => s.current)
  const projects = useStudio((s) => s.projects)
  const settings = useStudio((s) => s.settings)
  const models = useStudio((s) => s.models)
  return { rolePicks, ...chosenRoles(picks, { current, projects, settings, models }) }
}

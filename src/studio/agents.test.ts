import { describe, expect, it } from 'vitest'
import { CATALOG, offered } from '../../sidecar/src/offered'
import { withSaved } from './agents'

const all = offered(CATALOG)

describe('withSaved', () => {
  it('adds each older version a person can have saved, by its name', () => {
    for (const { provider, versions } of CATALOG.families) {
      for (const { modelId, name } of versions.slice(1)) {
        expect(withSaved(all, { provider, modelId })[all.length]).toMatchObject({ provider, modelId, name })
      }
    }
  })

  it('adds nothing for an offered model, a signed-out provider, or a model this app cannot run', () => {
    const { provider, versions } = CATALOG.families[CATALOG.lead]!
    const older = { provider, modelId: versions[versions.length - 1]!.modelId }
    const signedOut = all.filter((model) => model.provider !== provider)
    expect(withSaved(all, undefined)).toBe(all)
    expect(withSaved(all, { provider, modelId: versions[0].modelId })).toBe(all)
    expect(withSaved(signedOut, older)).toBe(signedOut)
    expect(withSaved([], older)).toEqual([])
    expect(withSaved(all, { provider, modelId: 'claude-opus-from-a-newer-app' })).toBe(all)
  })
})

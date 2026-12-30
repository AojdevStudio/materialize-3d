import { expect, test } from 'bun:test'
import fc from 'fast-check'
import { InMemoryCredentialStore } from '@earendil-works/pi-ai'
import { inferenceModels } from '../src/inference'
import { CATALOG, type Catalog, offered } from '../src/offered'

test('inference can resolve every picker and saved chat version', () => {
  const models = inferenceModels(new InMemoryCredentialStore())
  for (const { provider, versions } of CATALOG.families) {
    for (const { modelId } of versions) {
      expect(models.getModel(provider, modelId)?.id).toBe(modelId)
    }
  }
})

test('any run of new versions in a family leaves every earlier version as it was, and the picker offers the last', () => {
  const now = inferenceModels(new InMemoryCredentialStore())
  fc.assert(
    fc.property(fc.nat(CATALOG.families.length - 1), fc.array(fc.option(fc.integer({ min: 1 }), { nil: undefined }), { minLength: 1, maxLength: 4 }), (at, windows) => {
      const added = windows.map((contextWindow, i) => ({ modelId: `next-${i}`, name: `Next ${i}`, ...(contextWindow && { overrides: { contextWindow, compat: { supportsStore: true } } }) }))
      const [first, ...older] = [...added.toReversed(), ...CATALOG.families[at]!.versions]
      const future: Catalog = { ...CATALOG, families: CATALOG.families.map((family, i) => (i === at ? { ...family, versions: [first!, ...older] } : family)) }
      const then = inferenceModels(new InMemoryCredentialStore(), future)
      for (const { provider, versions } of CATALOG.families) {
        for (const { modelId } of versions) expect(then.getModel(provider, modelId)).toEqual(now.getModel(provider, modelId)!)
      }
      const { provider, versions } = CATALOG.families[at]!
      let previous = now.getModel(provider, versions[0].modelId)!
      for (const { modelId, name, overrides } of added) {
        previous = { ...previous, ...overrides, compat: { ...previous.compat, ...overrides?.compat }, id: modelId, name }
        expect(then.getModel(provider, modelId)).toEqual(previous)
      }
      expect(offered(future).map((model) => model.name)).toEqual(offered(CATALOG).map((model, i) => (i === at ? added.at(-1)!.name : model.name)))
    }),
    { numRuns: 200 },
  )
})

import { expect, test } from 'bun:test'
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

test('each family can ship a new version before pi-ai does', () => {
  const future: Catalog = {
    ...CATALOG,
    families: CATALOG.families.map((family) => ({
      ...family,
      versions: [{ modelId: `next-${family.name}`, name: `Next ${family.name}`, overrides: { contextWindow: 12345 } }, ...family.versions],
    })),
  }
  const models = inferenceModels(new InMemoryCredentialStore(), future)
  for (const [index, option] of offered(future).entries()) {
    const family = CATALOG.families[index]!
    const previous = models.getModel(family.provider, family.versions[0].modelId)!
    expect(option.name).toBe(`Next ${family.name}`)
    expect(models.getModel(option.provider, option.modelId)).toEqual({
      ...previous, id: `next-${family.name}`, name: option.name, contextWindow: 12345,
    })
  }
})

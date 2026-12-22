/**
 * To add a version, prepend { modelId, name } to its family's versions. Keep the old rows for saved chats.
 * Check the ID on this provider route. If pi-ai lacks it, inference copies the preceding release and applies
 * any changed fields in overrides. Current overrides come from pi-ai 1.11.0 dist/providers/data/<provider>.json.
 * Run bun test test/catalog.test.ts from sidecar. A new install takes the newest lead. Existing defaults keep their saved ID.
 */
import { ASTRA_MODEL, DEFAULT_PROVIDER, type ModelChoice, type ModelOption, type ProviderId, type Thinking } from './protocol'

type Rates = { input: number; output: number; cacheRead: number; cacheWrite: number }
type Overrides = {
  contextWindow?: number
  maxTokens?: number
  cost?: Rates & { tiers?: (Rates & { inputTokensAbove: number })[] }
  thinkingLevelMap?: Partial<Record<Thinking, string | null>>
  input?: ('text' | 'image')[]
  inputLimits?: { images: { resize: { maxWidth: number; maxHeight: number; maxBytes: number; jpegQuality: number } } }
  compat?: {
    forceAdaptiveThinking?: boolean
    supportsMidConvoEffort?: boolean
    supportsMidConvoSystemMessages?: boolean
    supportsMidConvoToolChanges?: boolean
    supportsStrictTools?: boolean
    allowedFallbackModels?: { provider: string; model: string; cost: Rates }[]
    supportsOpenAIGrammarTools?: boolean
    supportsAdditionalTools?: boolean
    supportsToolSearch?: boolean
    supportsStore?: boolean
    supportsStrictMode?: boolean
    maxTokensField?: 'max_tokens' | 'max_completion_tokens'
  }
}
type Version = { modelId: string; name: string; overrides?: Overrides }

/** A model family: its provider, the short name and one line the app shows, and its versions, newest first. */
export type Family = { provider: ProviderId; name: string; description: string; template?: string; versions: readonly [Version, ...Version[]] }

/** The families in menu order. `lead` and `helper` index the families whose newest version a new chat starts with. */
export type Catalog = { families: readonly Family[]; lead: number; helper: number }

const OPUS: Family = {
  provider: DEFAULT_PROVIDER, name: 'Opus', description: 'Best for design and checks. Recommended.',
  versions: [
    { modelId: 'claude-opus-5-6', name: 'Opus 5.6' },
    { modelId: 'claude-opus-5-5', name: 'Opus 5.5' },
  ],
}

/** The lead a new install starts on: the newest Opus, the catalog's lead family. */
export const DEFAULT_MODEL: ModelChoice = { provider: OPUS.provider, modelId: OPUS.versions[0].modelId }

const codexCompat = {
  supportsOpenAIGrammarTools: true, supportsAdditionalTools: true, supportsToolSearch: true,
  supportsMidConvoSystemMessages: true, supportsMidConvoEffort: true,
}

export const CATALOG: Catalog = {
  families: [
    OPUS,
    {
      provider: 'anthropic', name: 'Sonnet', description: 'Faster, a little less careful.',
      versions: [
        { modelId: 'claude-sonnet-5-6', name: 'Sonnet 5.6' },
        { modelId: 'claude-sonnet-5-5', name: 'Sonnet 5.5' },
      ],
    },
    {
      provider: 'anthropic', name: 'Fable', description: 'Strong at explaining and writing guides.', template: 'claude-fable-5-1',
      versions: [
        {
          modelId: 'claude-fable-5-2', name: 'Fable 5.2',
          overrides: {
            cost: { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
            compat: {
              forceAdaptiveThinking: true, supportsMidConvoEffort: true, supportsMidConvoSystemMessages: true,
              supportsMidConvoToolChanges: true, supportsStrictTools: true,
              allowedFallbackModels: [{ provider: 'anthropic', model: 'claude-opus-5', cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 } }],
            },
          },
        },
      ],
    },
    {
      provider: 'openai-codex', name: 'GPT Sol', description: 'Use GPT as the main agent instead.',
      versions: [
        {
          modelId: 'gpt-6.2-sol', name: 'GPT 6.2 Sol',
          overrides: { compat: codexCompat },
        },
        { modelId: 'gpt-6.1-sol', name: 'GPT 6.1 Sol' },
      ],
    },
    {
      provider: ASTRA_MODEL.provider, name: 'Astra', description: 'GPT on your ChatGPT plan, good for drawings.',
      versions: [
        {
          modelId: 'gpt-6.3-astra', name: 'GPT 6.3 Astra',
          overrides: {
            cost: { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10, tiers: [{ inputTokensAbove: 272000, input: 16, output: 60, cacheRead: 0.8, cacheWrite: 20 }] },
            compat: codexCompat,
          },
        },
        { modelId: ASTRA_MODEL.modelId, name: 'Astra' },
      ],
    },
    {
      provider: 'opencode-go', name: 'GLM', description: 'An open model on your OpenCode Go plan.',
      versions: [
        {
          modelId: 'glm-5.4', name: 'GLM 5.4',
          overrides: {
            input: ['text', 'image'],
            compat: { supportsStore: false, supportsStrictMode: true, maxTokensField: 'max_tokens' },
            inputLimits: { images: { resize: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4718592, jpegQuality: 80 } } },
          },
        },
        { modelId: 'glm-5.3', name: 'GLM 5.3' },
      ],
    },
    { provider: 'opencode-go', name: 'Kimi', description: 'An open model on your OpenCode Go plan.', versions: [{ modelId: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro' }] },
  ],
  lead: 0,
  helper: 4,
}

/** A family's newest version, as the picker offers it. */
export const newest = (family: Family): ModelOption => ({
  provider: family.provider,
  modelId: family.versions[0].modelId,
  name: family.versions[0].name,
  description: family.description,
})

/** The newest version of each family, in menu order. Logins filters it down to the models the person can run. */
export const offered = (catalog: Catalog): ModelOption[] => catalog.families.map((family, index) =>
  index === catalog.helper ? { ...newest(family), defaultHelper: true } : newest(family),
)

const familyOf = (catalog: Catalog, { provider, modelId }: ModelChoice) =>
  catalog.families.find((family) => family.provider === provider && family.versions.some((v) => v.modelId === modelId))

/** What takes a removed version's place: the newest version of its family, or null when that is the removed one. */
export function replacementFor(catalog: Catalog, model: ModelChoice): ModelChoice | null {
  const family = familyOf(catalog, model)
  if (family === undefined || family.versions[0].modelId === model.modelId) return null
  return { provider: family.provider, modelId: family.versions[0].modelId }
}

/**
 * The name the app shows for a model: its version's short name in any family, or the id when the catalog has none, as
 * for a model an older version saved.
 */
export const modelName = (model: ModelChoice, catalog: Catalog = CATALOG): string =>
  familyOf(catalog, model)?.versions.find((v) => v.modelId === model.modelId)?.name ?? model.modelId

import { CATALOG, familyOf, modelName } from '../../sidecar/src/offered'
import { ASTRA_MODEL, type Login, type ModelChoice, type ModelOption, type ProviderId } from '../../sidecar/src/protocol'
import claude from '../assets/icons/claude.svg?raw'
import openai from '../assets/icons/openai.svg?raw'

/** The agents setup offers a sign-in to, by the name and icon people know them by. */
export const AGENTS: readonly { id: string; provider: ProviderId; name: string; icon: string }[] = [
  { id: 'claude', provider: 'anthropic', name: 'Claude', icon: claude },
  { id: 'chatgpt', provider: 'openai-codex', name: 'ChatGPT', icon: openai },
]

export const astraSignedIn = (logins: Login[]) => logins.some((login) => login.provider === ASTRA_MODEL.provider && login.login !== null)

export const sameModel = (a: ModelChoice, b: ModelChoice) => a.provider === b.provider && a.modelId === b.modelId

/**
 * The models to pick a default from: the offered ones, then the saved default when a newer version took its place, so
 * the list shows what new chats start with. A provider with no offered model is signed out, and adds nothing. Neither
 * does a model this app has no definition for, such as one a newer app saved, because it cannot run.
 */
export const withSaved = (models: ModelOption[], saved: ModelChoice | undefined): ModelOption[] =>
  saved === undefined ||
  models.some((model) => sameModel(model, saved)) ||
  !models.some((model) => model.provider === saved.provider) ||
  familyOf(CATALOG, saved) === undefined
    ? models
    : [...models, { provider: saved.provider, modelId: saved.modelId, name: modelName(saved), description: 'Your current default.' }]

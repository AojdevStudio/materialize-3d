import { arr, bool, compile, int, lit, map, nullable, num, obj, opt, str, union } from '@earendil-works/pi-schema'
import { toolchain } from './agent'
import { type Chats, model, roles } from './chat'
import type { Engines } from './engines'
import type { Handlers, Host } from './host'
import type { Logins } from './inference'
import type { Mobile } from './mobile'
import { offered } from './offered'
import { savePicture } from './pictures'
import { type AppState, ENGINES, type Need, PLATES, PROVIDERS, SETUP_STEPS, type SidecarEvent, THINKING } from './protocol'
import { wasResized } from './rebuild'
import { getSizes } from './sizes'
import type { Store } from './store'

export interface Services {
  host: Host
  store: Store
  logins: Logins
  chats: Chats
  version: string
  /** The import of the chats from before the store: the folder it could not read, and a way to run it again. */
  legacy: { blocked(): string | null; retry(): Promise<{ imported: number; blocked: string | null }> }
  /** The folder pasted pictures are kept in until they are sent, outside every project. */
  pictures: string
  mobile: Mobile
  /** What each modeling engine lacks on this machine. */
  engines: Engines
  /** Tells the window and every paired device's open stream. */
  emit(event: SidecarEvent): void
}

const step = union(SETUP_STEPS.map((value) => lit(value)))
const thinking = union(THINKING.map((value) => lit(value)))
const plate = union(PLATES.map((value) => lit(value)))
const printer = obj({ machine: str({ minLength: 1 }), process: str({ minLength: 1 }), filament: str({ minLength: 1 }), plate: opt(plate) })
const provider = union(PROVIDERS.map((value) => lit(value)))
const engine = union(ENGINES.map((value) => lit(value)))

/**
 * Every method the window can call, each parsed at the pipe before it runs. `sidecar/test/protocol.test.ts` checks that
 * each params schema takes exactly what `Methods` names.
 */
export function handlers(services: Services) {
  const { host, store, logins, chats, version, legacy, pictures, mobile, engines } = services
  const state = async (): Promise<AppState> => ({ ...(await store.state()), importBlocked: legacy.blocked() })
  return {
    'app.ping': { params: compile(obj({})), run: async () => ({ version }) },
    'state.get': { params: compile(obj({})), run: state },
    'setup.set': {
      params: compile(obj({ step, done: bool() })),
      run: async (setup) => {
        await store.setSetup(setup)
        return state()
      },
    },
    'settings.set': {
      params: compile(obj({ model: opt(model), thinking: opt(thinking), astra: opt(bool()) })),
      run: async (change) => {
        await store.setSettings(change)
        return state()
      },
    },
    'printer.set': {
      params: compile(printer),
      run: async (chosen) => {
        await host.request('printer.check', chosen)
        await store.setSettings({ printer: chosen })
        return state()
      },
    },
    'setup.check': {
      params: compile(obj({ project: opt(str()), engine: opt(engine) })),
      run: async ({ project, engine }) => {
        const retired = project === undefined ? [] : await store.retiredFor(project)
        const replace = retired.map((r): Need => ({ kind: 'model', fix: store.retiredFix(r), retired: r }))
        const building = project === undefined ? (engine ?? 'manifold') : (await store.project(project)).engine
        return [...replace, ...(await logins.needsFor((await store.pairFor(project)).lead)), ...(await engines.needs(building))]
      },
    },
    'setup.tools': { params: compile(obj({})), run: () => toolchain() },
    'legacy.import': { params: compile(obj({})), run: () => legacy.retry() },
    'drafts.picture': {
      params: compile(obj({ name: str({ minLength: 1 }), data: str() })),
      run: async ({ name, data }) => savePicture(pictures, name, data),
    },
    'drafts.set': {
      params: compile(obj({ key: str(), text: str(), attachments: arr(str()) })),
      run: async ({ key, text, attachments }) => ({ rev: await store.setDraft(key, { text, attachments }) }),
    },
    'auth.status': { params: compile(obj({})), run: () => logins.status() },
    'auth.setKey': {
      params: compile(obj({ provider, key: str({ minLength: 1 }), baseUrl: opt(str({ minLength: 1 })) })),
      run: async ({ provider, key, baseUrl }) => {
        await logins.setKey(provider, key, baseUrl)
        return logins.status()
      },
    },
    'auth.login': {
      params: compile(obj({ provider })),
      run: async ({ provider }) => {
        logins.login(provider)
        return null
      },
    },
    'auth.answer': {
      params: compile(obj({ provider, text: str() })),
      run: async ({ provider, text }) => {
        logins.answer(provider, text)
        return null
      },
    },
    'auth.logout': {
      params: compile(obj({ provider })),
      run: async ({ provider }) => {
        await logins.logout(provider)
        return logins.status()
      },
    },
    'sizes.get': {
      params: compile(obj({ project: str() })),
      run: async ({ project: id }) => {
        const project = await store.project(id)
        return { ...getSizes(store.projectsDir, project), ...(wasResized(store.projectsDir, project) ? { resized: true as const } : {}) }
      },
    },
    'sizes.apply': {
      params: compile(obj({ project: str(), values: map(num()) })),
      run: ({ project, values }) => chats.applySizes(project, values),
    },
    'versions.list': {
      params: compile(obj({ project: str() })),
      run: ({ project }) => chats.listVersions(project),
    },
    'versions.save': {
      params: compile(obj({ project: str(), source: opt(union([lit('sizes'), lit('auto')])), label: opt(str()) })),
      run: ({ project, source, label }) =>
        chats.saveVersion(project, { ...(source === undefined ? {} : { source }), ...(label === undefined ? {} : { label }) }),
    },
    'versions.restore': {
      params: compile(obj({ project: str(), version: int({ minimum: 1 }) })),
      run: ({ project, version }) => chats.restoreVersion(project, version),
    },
    'chat.open': { params: compile(obj({ project: str() })), run: ({ project }) => chats.open(project) },
    'chat.send': {
      params: compile(obj({ key: str({ minLength: 1 }), rev: int(), pair: opt(roles), engine: opt(engine) })),
      run: async ({ key, rev, pair, engine }) => ({ project: await chats.send(key, rev, pair, engine ?? 'manifold') }),
    },
    'chat.stop': {
      params: compile(obj({ project: str() })),
      run: async ({ project }) => {
        await chats.stop(project)
        return null
      },
    },
    'chat.retry': {
      params: compile(obj({ project: str() })),
      run: async ({ project }) => {
        await chats.retry(project)
        return null
      },
    },
    'models.list': { params: compile(obj({})), run: () => logins.runnable(offered(store.catalog)) },
    'projects.setLead': {
      params: compile(obj({ project: str(), model })),
      run: ({ project, model }) => chats.setRoles(project, { lead: model }),
    },
    'projects.setHelper': {
      params: compile(obj({ project: str(), model: nullable(model) })),
      run: ({ project, model }) => chats.setRoles(project, { helper: model }),
    },
    'projects.status': { params: compile(obj({})), run: () => chats.status() },
    'projects.markPrinted': {
      params: compile(obj({ project: str() })),
      run: async ({ project }) => {
        await chats.markPrinted(project, true)
        return null
      },
    },
    'agent.tools': { params: compile(obj({ project: str() })), run: ({ project }) => chats.tools(project) },
    'mobile.pair': { params: compile(obj({})), run: () => mobile.pair() },
    'mobile.devices': { params: compile(obj({})), run: () => mobile.devices() },
    'mobile.forget': { params: compile(obj({ device: str() })), run: ({ device }) => mobile.forget(device) },
  } satisfies Handlers
}

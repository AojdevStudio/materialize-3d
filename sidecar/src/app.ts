import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import type { MutableModels } from '@earendil-works/pi-ai'
import { createRegistry, type ToolRegistration } from '@earendil-works/pi-durable'
import { type AgentHost, agentExtension, agentTools, engineNeeds, NoProjectFolder, ProjectEnv } from './agent'
import { blenderMcpIn, findBlender } from './blender/found'
import { releaseWhenIdle } from './blender/idle'
import { BlenderSessions } from './blender/session'
import { blenderTools } from './blender/tools'
import { Busy } from './busy'
import { Chats } from './chat'
import { Host } from './host'
import { inferenceModels, KeychainCredentials, Logins } from './inference'
import { legacyProjects } from './legacy'
import { handlers } from './methods'
import { Mobile, PhoneEvents } from './mobile'
import type { Catalog } from './offered'
import { sweepPictures } from './pictures'
import { EXIT, FLAGS, MOBILE_PORT, PICTURES_FOLDER, type SidecarEvent } from './protocol'
import { Store, StoreInUse } from './store'

export interface SidecarOptions {
  argv: string[]
  /** Tests only: providers beside the app's three, such as a scripted model. */
  addProviders?(models: MutableModels): void
  /** Tests only: a model catalog in place of the app's, such as one with a newer version. */
  catalog?: Catalog
  /** Tests only: the port the phone service listens on, in place of `MOBILE_PORT`. */
  mobilePort?: number
  /** Tests only: how long a pairing code works, in place of five minutes. */
  pairingTtlMs?: number
  /**
   * The bake-off harness only (`headless.ts`): the agent's tools as the chats offer them, each wrapped to watch its
   * calls, and the store once it is open, to read the transcript. The tools keep their names, order, and behavior.
   */
  observe?: { tools(tools: readonly ToolRegistration[]): readonly ToolRegistration[]; opened(store: Store): void }
}

/** The sidecar from start to quit: open the store, serve the pipe until stdin closes, then close the store. */
export async function runSidecar({ argv, addProviders, catalog, mobilePort = MOBILE_PORT, pairingTtlMs = 5 * 60_000, observe }: SidecarOptions): Promise<never> {
  // Stdout carries protocol lines only, so a library that logs cannot corrupt the pipe.
  console.log = console.error
  console.info = console.error
  console.debug = console.error

  const { values } = parseArgs({
    args: argv,
    options: {
      [FLAGS.appVersion]: { type: 'string' },
      [FLAGS.data]: { type: 'string' },
      [FLAGS.projects]: { type: 'string' },
      [FLAGS.blenderMcp]: { type: 'string' },
    },
    strict: true,
  })
  const { [FLAGS.data]: data, [FLAGS.projects]: projects } = values
  if (data === undefined || projects === undefined) throw new Error(`usage: --${FLAGS.data} <store folder> --${FLAGS.projects} <projects folder>`)
  const version = values[FLAGS.appVersion] ?? 'dev'
  // The app bundles the pinned server and bridge beside the sidecar.
  const blenderMcp = values[FLAGS.blenderMcp] ?? dirname(process.execPath)

  const host = new Host((line) => process.stdout.write(line))
  // The store opens with the models and the agent's tools, and both call back into it, the tools into the chats too.
  // A call waits until the sidecar has made them.
  const opened = Promise.withResolvers<{ store: Store; chats: Chats }>()
  const credentials = new KeychainCredentials(host, async (provider) => (await opened.promise).store.loginSaved(provider))
  const models = inferenceModels(credentials)
  addProviders?.(models)

  const registry = createRegistry()
  const deps: AgentHost = {
    host,
    projectOf: async (conversation) => (await opened.promise).store.projectOf(conversation),
    signedIn: async (conversation, task, provider, context, after) => (await opened.promise).chats.loginFor(conversation, task, provider, context, after),
    loginSaves: async (provider) => (await opened.promise).store.loginSaves(provider),
    printer: async () => (await opened.promise).store.printer(),
    helperOf: async (conversation) => (await opened.promise).chats.helperOf(conversation),
    retired: async (conversation, model) => (await opened.promise).chats.retired(conversation, model),
  }
  const blender = await openBlender(blenderMcp, join(data, 'blender'))
  // The Blender engine offers the manifold engine's tools and then Blender's, so its list holds every tool the app has.
  const blenderOnly = blender === null ? [] : blenderTools(blender)
  const made = blender === null ? agentTools(deps) : agentTools(deps, { engine: 'blender', tools: blenderOnly })
  const all = observe?.tools(made) ?? made
  const extension = agentExtension(all)
  registry.install(extension)
  // The bake-off may wrap the tools it observes, so Blender's are told apart by name.
  const tools = { manifold: all.filter((tool) => !blenderOnly.some((own) => own.name === tool.name)), blender: blender === null ? null : all }

  let store: Store
  try {
    store = await Store.open({
      dataDir: data,
      projectsDir: projects,
      models,
      registry,
      ...(catalog === undefined ? {} : { catalog }),
      env: ({ cwd }) => {
        if (cwd === undefined) throw new NoProjectFolder()
        return new ProjectEnv({ cwd })
      },
    })
  } catch (error) {
    if (!(error instanceof StoreInUse)) throw error
    console.error(error.message)
    process.exit(EXIT.storeInUse)
  }
  // A store that fails is not used again. Rust starts a new sidecar, which reopens it from what was committed.
  void store.harness.closed.then((end) => {
    if (end.kind !== 'failed') return
    console.error(`the store failed: ${end.error instanceof Error ? end.error.message : String(end.error)}`)
    process.exit(1)
  })

  // Every event reaches the window, and a chat's changes also reach each paired device's open stream.
  const phones = new PhoneEvents()
  // A project's Blender ends once its chat sits idle. The chat event names the project, whose folder is the session's.
  const idle = releaseWhenIdle((project) => {
    blender?.close(join(projects, project)).catch((error: unknown) => console.error(`ending the Blender of ${project} failed: ${String(error)}`))
  })
  const emit = (event: SidecarEvent) => {
    host.emit(event)
    phones.send(event)
    if (blender !== null && event.type === 'chat') idle.seen(event.project, event.running)
  }
  const busy = new Busy(host)
  const blenderState = { folder: blenderMcp, listed: blender !== null }
  const chats = new Chats({ store, models, extension, tools, engineNeeds: (engine) => engineNeeds(engine, blenderState), version, busy, emit })
  opened.resolve({ store, chats })
  observe?.opened(store)
  const logins = new Logins(models, credentials, emit, (provider) => {
    chats.signedIn(provider).catch((error: unknown) => console.error(`resuming turns after a sign-in failed: ${String(error)}`))
  })
  console.error(`agent tools: ${all.map((tool) => tool.name).join(', ')}`)

  // The import asks Rust for nothing, so it ends before the pipe opens and the first call sees every old chat. Projects
  // already in the index were imported before, and their transcripts are not read again. It runs again when the person
  // asks, as after letting the app read a projects folder macOS kept from it.
  const importOld = async () => {
    const known = new Set((await store.projects()).map((project) => project.id))
    const { found, blocked } = legacyProjects(projects, known)
    const imported = await store.importLegacy(found)
    if (imported.length > 0) console.error(`imported ${imported.length} chats from before the store: ${imported.join(', ')}`)
    return { imported: imported.length, blocked }
  }
  let oldChats = await importOld()
  const pictures = join(dirname(data), PICTURES_FOLDER)
  // A start screen send cut off after its project was made still sends the draft it moved, so that draft's pictures
  // stay too.
  sweepPictures(pictures, await store.keptDrafts())
  const legacy = {
    blocked: () => oldChats.blocked,
    retry: async () => {
      oldChats = await importOld()
      return oldChats
    },
  }
  // The pipe opens before the pass is asked for and before the reconcile, which asks Rust's Keychain whether a
  // waited-on login is there now.
  const mobile = new Mobile({ store, chats, logins, version, pictures, events: phones, emit, port: mobilePort, pairingTtlMs })
  const serving = host.serve(handlers({ host, store, logins, chats, version, legacy, pictures, mobile, blender: blenderState, emit }), process.stdin)
  // Work a crash cut off resumes only with the pass. Without it an update is installing, and the work resumes after
  // the restart.
  const resumable = await busy.watch(store.harness)
  host.emit({ type: 'ready', version })
  if (resumable) await chats.reconcile()
  else {
    // The update restarts the app, and the work resumes then. If the install fails instead, the gate opens again.
    console.error('an update is installing, so the work a crash cut off waits for it')
    void busy
      .pass()
      .then((held) => (held ? chats.reconcile() : undefined))
      .catch((error: unknown) => console.error(`resuming the work a crash cut off failed: ${String(error)}`))
  }
  await serving
  mobile.stop()
  busy.close()
  await chats.close()
  idle.stop()
  await blender?.closeAll()
  await store.close()
  process.exit(EXIT.done)
}

/**
 * The Blender engine's sessions, when `folder` holds the pinned server and bridge and the server lists its tools. Null
 * otherwise, and a chat on the Blender engine then waits on the toolchain check's fix. Blender itself is looked for
 * each time a project's Blender starts, so one installed while the app runs is found. `userResources` is Blender's
 * own user folder for the engine, apart from the person's Blender config.
 */
async function openBlender(folder: string, userResources: string): Promise<BlenderSessions | null> {
  const mcp = await blenderMcpIn(folder)
  if (mcp === null) {
    console.error(`the Blender engine is off: ${folder} does not hold the pinned rust-blender-mcp server and bridge`)
    return null
  }
  try {
    return await BlenderSessions.open({
      ...mcp,
      get blender() {
        return findBlender() ?? 'blender'
      },
      userResources,
    })
  } catch (error) {
    console.error(`the Blender engine is off: its server did not list its tools: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}

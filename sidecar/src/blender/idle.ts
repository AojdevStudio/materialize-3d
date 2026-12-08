/**
 * Ends a project's Blender once no Blender call has run in it for a while, so moving from chat to chat does not keep a
 * headless Blender and its server alive per project until the app quits. The next call starts a new Blender and
 * rebuilds the scene from the project's `build/scene.py`, as after a crash (`session.ts`).
 *
 * It follows the calls themselves, not the chat: a release starts only while no call runs in that project, and a call
 * that comes while a release ends that project's Blender waits for it to finish, then runs in a new one. So a release
 * never cuts off a call, and never refuses one.
 */
import type { ToolRegistration } from '@earendil-works/pi-durable'
import { ProjectEnv } from '../agent'

/** How long a project goes with no Blender call before its Blender ends. */
export const IDLE_MS = 10 * 60_000

type Folder = { calls: number; wait: ReturnType<typeof setTimeout> | undefined; closing: Promise<void> | undefined }

/**
 * Wraps the Blender engine's tools so each project's Blender ends `ms` after its last call, by `close(folder)`. `stop`
 * cancels every wait, as at quit, when every Blender ends anyway.
 */
export function releaseWhenIdle(close: (folder: string) => Promise<void>, ms = IDLE_MS) {
  const folders = new Map<string, Folder>()
  const folderOf = (folder: string) => {
    let state = folders.get(folder)
    if (state === undefined) folders.set(folder, (state = { calls: 0, wait: undefined, closing: undefined }))
    return state
  }
  const arm = (folder: string, state: Folder) => {
    state.wait = setTimeout(() => {
      state.wait = undefined
      if (state.calls > 0) return
      // A close that fails leaves the session as it was. The next call goes on either way.
      state.closing = close(folder)
        .catch((error: unknown) => console.error(`ending the Blender of ${folder} failed: ${String(error)}`))
        .finally(() => {
          state.closing = undefined
        })
    }, ms)
  }

  /** Runs one Blender call in `folder`: it waits out a release under way, and holds off the next one until it ends. */
  async function during<T>(folder: string, call: () => Promise<T>): Promise<T> {
    const state = folderOf(folder)
    clearTimeout(state.wait)
    state.wait = undefined
    state.calls++
    try {
      await state.closing
      return await call()
    } finally {
      state.calls--
      if (state.calls === 0) arm(folder, state)
    }
  }

  return {
    during,
    /** `tool` with each call run by `during`, in the project folder its call works in. */
    wrap(tool: ToolRegistration): ToolRegistration {
      return {
        ...tool,
        execute: (args, api, context) => (api.env instanceof ProjectEnv ? during(api.env.cwd, () => tool.execute(args, api, context)) : tool.execute(args, api, context)),
      }
    },
    stop() {
      for (const state of folders.values()) clearTimeout(state.wait)
      folders.clear()
    },
  }
}

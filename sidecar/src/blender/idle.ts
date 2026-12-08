/**
 * Ends a project's Blender once its chat sits idle, so moving from chat to chat does not keep a headless Blender and
 * its server alive per project until the app quits. A turn that starts again before the wait ends keeps it. The next
 * Blender call after a release starts a new Blender and rebuilds the scene from the project's `build/scene.py`, as
 * after a crash (`session.ts`).
 */

/** How long a chat sits with no running turn before its Blender ends. */
export const IDLE_MS = 10 * 60_000

/**
 * Follows each chat's running state, from the sidecar's `chat` events, and calls `release` for a project whose chat
 * stayed idle for `ms`. `stop` cancels every wait, as at quit, when every Blender ends anyway.
 */
export function releaseWhenIdle(release: (project: string) => void, ms = IDLE_MS) {
  const waits = new Map<string, ReturnType<typeof setTimeout>>()
  return {
    seen(project: string, running: boolean) {
      clearTimeout(waits.get(project))
      waits.delete(project)
      if (running) return
      waits.set(
        project,
        setTimeout(() => {
          waits.delete(project)
          release(project)
        }, ms),
      )
    },
    stop() {
      for (const wait of waits.values()) clearTimeout(wait)
      waits.clear()
    },
  }
}

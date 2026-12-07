/**
 * A process the adapter starts in a process group of its own and owns until it ends.
 *
 * The group is signalled only while the adapter still owns it: on `stop` while the leader runs, and once more at the
 * moment the leader exits, to end what it left in the group. After that the group's number is never used again, so a
 * number the system gives to a new group later can never be signalled.
 */
import { type ChildProcess, spawn, type SpawnOptions } from 'node:child_process'

export class Owned<C extends ChildProcess = ChildProcess> {
  /** Resolves once the process has ended, or could not start. */
  readonly exited: Promise<void>
  private ended = false

  constructor(readonly child: C) {
    this.exited = new Promise((resolve) => {
      const end = () => {
        if (this.ended) return
        // Ended before the sweep, so `stop` can no longer reach the group.
        this.ended = true
        signalGroup(child)
        resolve()
      }
      child.once('exit', end)
      // A process that could not start fires `error` and never `exit`.
      child.once('error', end)
    })
  }

  get running() {
    return !this.ended
  }

  /** Ends the process and everything in its group, while it is still the adapter's. */
  stop() {
    if (!this.ended) signalGroup(this.child)
  }
}

/** Starts `program` as the leader of a new process group. */
export function spawnOwned(program: string, args: readonly string[], options: Omit<SpawnOptions, 'detached'>): Owned {
  return new Owned(spawn(program, args, { ...options, detached: true }))
}

function signalGroup(child: ChildProcess) {
  if (child.pid === undefined) return
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
  }
}

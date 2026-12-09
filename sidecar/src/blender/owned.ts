/**
 * A process the adapter starts and owns until it ends, in a process group of its own that also holds a watch on the
 * sidecar. The watch ends the whole group within a second of the sidecar's end, so nothing outlives a sidecar that was
 * killed outright, a command mid-work included.
 *
 * The watch is also why signalling the group is safe. A group's number cannot go to a new group while any process is
 * in it, and the watch stays in the group until the group is signalled. The adapter signals each group once: at
 * `stop`, or when the command exits, to end what it left behind. It never signals that number again.
 */
import { type ChildProcess, type ChildProcessWithoutNullStreams, spawn, type StdioOptions } from 'node:child_process'

/**
 * Runs a command under a watch on the sidecar, in the command's own process group. `exec` gives the command the
 * shell's pid, which leads the group and is the pid `--pid` binds to.
 */
const WATCHED = [
  'sidecar=$1; shift',
  '(while kill -0 "$sidecar" 2>/dev/null; do sleep 1; done; kill -KILL 0) </dev/null >/dev/null 2>&1 &',
  'exec "$@"',
].join('\n')

export class Owned<C extends ChildProcess = ChildProcess> {
  /** Resolves once the command has ended, or could not start. */
  readonly exited: Promise<void>
  private ended = false
  private signalled = false

  constructor(readonly child: C) {
    this.exited = new Promise((resolve) => {
      const end = () => {
        if (this.ended) return
        this.ended = true
        this.signal()
        resolve()
      }
      child.once('exit', end)
      // A process that could not start fires `error` and never `exit`.
      child.once('error', end)
    })
  }

  /** Whether the command still runs and the adapter has not ended it. */
  get running() {
    return !this.ended && !this.signalled
  }

  /** Ends the command and everything in its group. */
  stop() {
    this.signal()
  }

  private signal() {
    if (this.signalled || this.child.pid === undefined) return
    this.signalled = true
    try {
      process.kill(-this.child.pid, 'SIGKILL')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
  }
}

const watched = (command: readonly string[]) => ['-c', WATCHED, 'm3d-watched', String(process.pid), ...command]

/** Starts `command` under a watch on this sidecar, as the leader of a new process group, with its output in files. */
export function spawnWatched(command: readonly string[], options: { cwd: string; env: Record<string, string>; stdio: StdioOptions }): Owned {
  return new Owned(spawn('/bin/sh', watched(command), { ...options, detached: true }))
}

/** Starts `command` like `spawnWatched`, with pipes to its input and output. */
export function spawnWatchedPiped(command: readonly string[], options: { cwd: string; env: Record<string, string> }): Owned<ChildProcessWithoutNullStreams> {
  return new Owned(spawn('/bin/sh', watched(command), { ...options, detached: true }))
}

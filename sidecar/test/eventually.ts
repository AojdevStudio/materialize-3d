/**
 * Waits until `ready` holds, or fails after `ms` and names the step that never came. A test waits for the work, never
 * for a fixed time, so a slow machine makes it slower but not red. This cap catches a hang only, so the test that waits
 * passes its own limit above it. scripts/ci/test-waits.test.ts holds every sidecar test to both.
 *
 * An async `ready` that never settles still fails at the deadline. It lives apart from ./sidecar, which compiles the
 * sidecar when it loads, so a test that never starts one can wait too.
 */
export async function eventually(what: string, ready: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms
  for (;;) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now()))
    })
    // A check that throws at once rejects here too, so the timer is always cleared. One that loses the race and fails
    // later is already answered, so its rejection is dropped, not left unhandled.
    const check = Promise.resolve().then(ready)
    check.catch(() => {})
    const held = await Promise.race([check, late]).finally(() => clearTimeout(timer))
    if (held) return
    if (Date.now() >= deadline) throw new Error(`timed out after ${ms / 1000} s waiting until ${what}`)
    await Bun.sleep(25)
  }
}

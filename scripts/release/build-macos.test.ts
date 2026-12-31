import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Stand-ins: `uname` reports an Apple Silicon Mac, so the test runs on Linux too. `bun` refuses, so a run that passes
// the checks on its settings ends at the next step and builds nothing.
const bin = mkdtempSync(join(tmpdir(), "m3d-build-macos-"));
afterAll(() => rmSync(bin, { recursive: true, force: true }));
for (const [name, body] of [["uname", 'case "$1" in -s) echo Darwin ;; *) echo arm64 ;; esac'], ["bun", "exit 1"]] as const) {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

const stopsAt = (settings: Record<string, string>) => {
  const run = Bun.spawnSync(["bash", join(import.meta.dir, "build-macos.sh")], {
    env: { PATH: `${bin}:/usr/bin:/bin`, RELEASE_PHASE: "compile", ...settings },
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(run.exitCode).toBe(1);
  return run.stderr.toString();
};

const key = { VITE_POSTHOG_KEY: "phc_test" };

test("a release build stops when it would count no usage data", () => {
  expect(stopsAt({})).toContain("set VITE_POSTHOG_KEY");
  expect(stopsAt(key)).toContain("set VITE_POSTHOG_HOST");
  expect(stopsAt({ ...key, VITE_POSTHOG_HOST: "http://us.i.posthog.com" })).toContain("set VITE_POSTHOG_HOST");
  expect(stopsAt({ ...key, VITE_POSTHOG_HOST: "https://us.i.posthog.com/ingest" })).toContain("set VITE_POSTHOG_HOST");
  expect(stopsAt({ ...key, VITE_POSTHOG_HOST: "https://us.i.posthog.com" })).toContain("release facts differ");
});

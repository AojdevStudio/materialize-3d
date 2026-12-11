import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, normalize } from "node:path";

// A sidecar test that reads M3D_TEST_BLENDER skips unless that variable names a Blender. In CI only the steps after
// scripts/ci/install-blender-linux.sh have it, because that script sets it through GITHUB_ENV. Those steps name their
// test files by hand, so a new Blender test skipped in CI until someone added it there (workflow-blender-smoke, #417).
const root = join(import.meta.dir, "../..");
const workflow = ".github/workflows/ci.yml";
const installer = "scripts/ci/install-blender-linux.sh";

type Step = { run?: string; "working-directory"?: string };
const jobs: Record<string, { steps?: Step[] }> = Bun.YAML.parse(readFileSync(join(root, workflow), "utf8")).jobs;

/** Every word of every `run:` script after the Blender install, as a repo-relative path from the step's directory. */
const named = new Set(
  Object.values(jobs).flatMap(({ steps = [] }) =>
    steps
      .slice(steps.findIndex((step) => step.run?.includes(installer)) + 1 || steps.length)
      .flatMap((step) =>
        (step.run ?? "").split(/\s+/).map((word) => normalize(join(step["working-directory"] ?? ".", word))),
      ),
  ),
);

const gated = readdirSync(join(root, "sidecar/test"))
  .filter((file) => file.endsWith(".test.ts"))
  .map((file) => `sidecar/test/${file}`)
  .filter((path) => readFileSync(join(root, path), "utf8").includes("M3D_TEST_BLENDER"));

test(`every sidecar test that reads M3D_TEST_BLENDER runs after ${installer} in ${workflow}`, () => {
  expect(gated.length).toBeGreaterThan(0);
  expect(gated.filter((path) => !named.has(path))).toEqual([]);
});

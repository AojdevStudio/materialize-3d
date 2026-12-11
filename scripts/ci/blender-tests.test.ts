import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, normalize } from "node:path";

// A sidecar test that reads M3D_TEST_BLENDER skips unless that variable names a Blender. In CI only the steps after
// scripts/ci/install-blender-linux.sh have it, because that script sets it through GITHUB_ENV. Those steps name their
// test files by hand, so a new Blender test skipped in CI until someone added it there (workflow-blender-smoke, #417).
const root = join(import.meta.dir, "../..");
const workflow = ".github/workflows/ci.yml";
const installer = "scripts/ci/install-blender-linux.sh";

type Step = { run?: string; if?: unknown; "working-directory"?: string };
const jobs: Record<string, { steps?: Step[] }> = Bun.YAML.parse(readFileSync(join(root, workflow), "utf8")).jobs;

// A command line that starts with `bun test`, after any VAR=value prefixes. Its file arguments end at a shell operator
// or comment, so a file named only in a comment or an echo does not count.
const bunTest = /^\s*(?:[A-Za-z_]\w*=\S*\s+)*bun test\s+([^#;&|]*)/;

/** The repo-relative files each unconditional `bun test` names after an unconditional Blender install. */
const named = new Set(
  Object.values(jobs).flatMap(({ steps = [] }) => {
    const at = steps.findIndex((step) => step.run?.includes(installer) && step.if === undefined);
    if (at === -1) return [];
    return steps
      .slice(at + 1)
      .filter((step) => step.if === undefined)
      .flatMap((step) =>
        (step.run ?? "")
          .split("\n")
          .flatMap((line) => line.match(bunTest)?.[1]?.split(/\s+/) ?? [])
          .filter((word) => word !== "")
          .map((word) => normalize(join(step["working-directory"] ?? ".", word.replace(/^(["'])(.*)\1$/, "$2")))),
      );
  }),
);

const gated = readdirSync(join(root, "sidecar/test"))
  .filter((file) => file.endsWith(".test.ts"))
  .map((file) => `sidecar/test/${file}`)
  .filter((path) => readFileSync(join(root, path), "utf8").includes("M3D_TEST_BLENDER"));

test(`every sidecar test that reads M3D_TEST_BLENDER runs after ${installer} in ${workflow}`, () => {
  expect(gated.length).toBeGreaterThan(0);
  expect(gated.filter((path) => !named.has(path))).toEqual([]);
});

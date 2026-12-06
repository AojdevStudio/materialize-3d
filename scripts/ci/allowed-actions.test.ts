import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The repo's Actions setting allows only GitHub-owned actions and the repos below. A workflow that uses
// any other action never starts (`startup_failure`), so it cannot report its own fault (#402).
// Copy of the setting: gh api repos/AojdevStudio/materialize-3d/actions/permissions/selected-actions
// Change the setting and this list together.
const allowedRepos = ["oven-sh/setup-bun", "dtolnay/rust-toolchain", "Swatinem/rust-cache", "pullfrog/pullfrog"];
const githubOwners = ["actions", "github"];

const root = join(import.meta.dir, "../..");

const files = (dir: string, name: RegExp) =>
  readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
    .filter((file) => name.test(file))
    .map((file) => join(dir, file));

/** The `uses:` values GitHub resolves: reusable-workflow jobs, workflow steps, and composite action steps. */
const actionRefs = (doc: unknown): string[] => {
  const record = (value: unknown): Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const stepRefs = (steps: unknown) => (Array.isArray(steps) ? steps : []).map((step) => record(step).uses);
  const { jobs, runs } = record(doc);
  return [
    ...Object.values(record(jobs)).flatMap((job) => [record(job).uses, ...stepRefs(record(job).steps)]),
    ...stepRefs(record(runs).steps),
  ].filter((uses): uses is string => typeof uses === "string");
};

/** `owner/repo[/path]@ref` passes when it is local, GitHub-owned, or its owner/repo is allowed. */
const allowed = (uses: string) => {
  if (uses.startsWith("./")) return true;
  const [owner = "", repo = ""] = uses.split("@")[0].toLowerCase().split("/");
  return (
    githubOwners.includes(owner) || allowedRepos.some((allowedRepo) => allowedRepo.toLowerCase() === `${owner}/${repo}`)
  );
};

// Start from every workflow and composite action, then follow each local `./` ref to its action.yml,
// so a local action outside .github/actions is checked too.
const pending = [...files(".github/workflows", /\.ya?ml$/), ...files(".github/actions", /(^|\/)action\.ya?ml$/)];
const seen = new Set(pending);
const uses: { path: string; value: string }[] = [];
// A local ref this checkout cannot read, such as an action from a second checkout, hides what it uses.
const unresolved: string[] = [];
for (const path of pending) {
  for (const value of actionRefs(Bun.YAML.parse(readFileSync(join(root, path), "utf8")))) {
    uses.push({ path, value });
    if (!value.startsWith("./")) continue;
    const manifest = ["action.yml", "action.yaml"]
      .map((name) => join(value, name))
      .find((candidate) => existsSync(join(root, candidate)));
    if (manifest === undefined) {
      // A reusable workflow ref names its own file, which the workflows scan already reads.
      if (!/\.ya?ml$/.test(value) || !existsSync(join(root, value))) unresolved.push(`${path}: ${value}`);
    } else if (!seen.has(manifest)) {
      seen.add(manifest);
      pending.push(manifest);
    }
  }
}

test("CI uses only actions the repo setting allows", () => {
  expect(uses.length).toBeGreaterThan(0);
  expect(uses.filter(({ value }) => !allowed(value)).map(({ path, value }) => `${path}: ${value}`)).toEqual([]);
});

test("every local action ref resolves to a manifest in this checkout", () => {
  expect(unresolved).toEqual([]);
});

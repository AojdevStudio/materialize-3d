import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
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

/** Every `uses:` value in a workflow or composite action: steps and reusable-workflow jobs. */
const usesValues = (node: unknown): string[] =>
  Array.isArray(node)
    ? node.flatMap(usesValues)
    : typeof node === "object" && node !== null
      ? Object.entries(node).flatMap(([key, value]) =>
          key === "uses" && typeof value === "string" ? [value] : usesValues(value),
        )
      : [];

/** `owner/repo[/path]@ref` passes when it is local, GitHub-owned, or its owner/repo is allowed. */
const allowed = (uses: string) => {
  if (uses.startsWith("./")) return true;
  const [owner = "", repo = ""] = uses.split("@")[0].toLowerCase().split("/");
  return (
    githubOwners.includes(owner) || allowedRepos.some((allowedRepo) => allowedRepo.toLowerCase() === `${owner}/${repo}`)
  );
};

const uses = [".github/workflows", ".github/actions"]
  .flatMap((dir) => files(dir, /\.ya?ml$/))
  .flatMap((path) => usesValues(Bun.YAML.parse(readFileSync(join(root, path), "utf8"))).map((value) => ({ path, value })));

test("CI uses only actions the repo setting allows", () => {
  expect(uses.length).toBeGreaterThan(0);
  expect(uses.filter(({ value }) => !allowed(value)).map(({ path, value }) => `${path}: ${value}`)).toEqual([]);
});

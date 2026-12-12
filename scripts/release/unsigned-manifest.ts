#!/usr/bin/env bun
/**
 * The record that carries an unsigned app from the Mac that compiles it to the Mac that signs it.
 *
 *   bun scripts/release/unsigned-manifest.ts write <dir> <commit> <version>
 *   bun scripts/release/unsigned-manifest.ts verify <dir> <commit> <version>
 *
 * `build-macos.sh` runs `write` in RELEASE_PHASE=compile after its checks pass. It records the commit, the version,
 * the host, the tool versions, the checks, and the SHA-256 of every file under <dir>. RELEASE_PHASE=sign runs
 * `verify`, which fails unless the commit and version are the ones given, every check passed, and every file hashes
 * to its recorded value with no file extra or missing.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join, relative } from "node:path";

/** The checks compile runs on the unsigned app. A manifest without each one as "pass" is refused. */
const CHECKS = ["e2e-harness", "build-machine-paths"] as const;
const MANIFEST = "manifest.json";

type Manifest = {
  commit: string;
  version: string;
  host: string;
  tools: Record<string, string>;
  checks: Record<string, string>;
  files: Record<string, string>;
};

/** Every regular file under dir but the manifest, by its path relative to dir. A symlink or other entry fails. */
function hashes(dir: string): Record<string, string> {
  const out: [string, string][] = [];
  // Bun's recursive readdir follows symlinks, so the walk reads one folder at a time.
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      const name = relative(dir, path);
      if (entry.isDirectory()) walk(path);
      else if (!entry.isFile()) throw new Error(`${name} is not a regular file`);
      else if (name !== MANIFEST) out.push([name, createHash("sha256").update(readFileSync(path)).digest("hex")]);
    }
  };
  walk(dir);
  return Object.fromEntries(out.sort(([a], [b]) => (a < b ? -1 : 1)));
}

function toolVersion(cmd: string[]): string {
  const p = Bun.spawnSync(cmd);
  if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")} failed: ${p.stderr.toString().trim()}`);
  return p.stdout.toString().trim();
}

const isStringMap = (v: unknown): v is Record<string, string> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "string");

function parse(raw: unknown): Manifest {
  const m = raw as Partial<Record<keyof Manifest, unknown>>;
  for (const key of ["commit", "version", "host"] as const) {
    if (typeof m[key] !== "string") throw new Error(`${MANIFEST} has no ${key}`);
  }
  for (const key of ["tools", "checks", "files"] as const) {
    if (!isStringMap(m[key])) throw new Error(`${MANIFEST} has no ${key} map`);
  }
  return m as Manifest;
}

const [cmd, dir, commit, version] = process.argv.slice(2);
if ((cmd !== "write" && cmd !== "verify") || !dir || !commit || !version) {
  console.error("usage: unsigned-manifest.ts write|verify <dir> <commit> <version>");
  process.exit(2);
}

if (cmd === "write") {
  const manifest: Manifest = {
    commit,
    version,
    host: hostname(),
    tools: {
      rustc: toolVersion(["rustc", "--version"]),
      cargo: toolVersion(["cargo", "--version"]),
      bun: Bun.version,
      sdk: toolVersion(["xcrun", "--sdk", "macosx", "--show-sdk-version"]),
      macos: toolVersion(["sw_vers", "-productVersion"]),
    },
    checks: Object.fromEntries(CHECKS.map((c) => [c, "pass"])),
    files: hashes(dir),
  };
  writeFileSync(join(dir, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`unsigned: ${Object.keys(manifest.files).length} files from ${manifest.host} at ${commit}`);
} else {
  const m = parse(JSON.parse(readFileSync(join(dir, MANIFEST), "utf8")));
  const problems: string[] = [];
  if (m.commit !== commit) problems.push(`it was built from ${m.commit}, not ${commit}`);
  if (m.version !== version) problems.push(`it is version ${m.version}, not ${version}`);
  for (const c of CHECKS) if (m.checks[c] !== "pass") problems.push(`the ${c} check did not pass on ${m.host}`);
  const disk = hashes(dir);
  for (const [name, hash] of Object.entries(m.files)) {
    const now = disk[name];
    if (now === undefined) problems.push(`${name} is missing`);
    else if (now !== hash) problems.push(`${name} differs from the build`);
  }
  for (const name of Object.keys(disk)) if (!(name in m.files)) problems.push(`${name} is not in the manifest`);
  for (const p of problems) console.error(`unsigned: ${p}`);
  if (problems.length > 0) process.exit(1);
  console.log(`unsigned: ${Object.keys(disk).length} files match the build from ${m.host} at ${commit}`);
}

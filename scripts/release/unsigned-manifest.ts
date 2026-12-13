#!/usr/bin/env bun
/**
 * The record that carries an unsigned app from the Mac that compiles it to the Mac that signs it.
 *
 *   bun scripts/release/unsigned-manifest.ts write <dir> <commit> <version>
 *   bun scripts/release/unsigned-manifest.ts verify <dir> <commit> <version> <manifest-sha256>
 *
 * `build-macos.sh` runs `write` in RELEASE_PHASE=compile after its checks pass. It records the commit, the version,
 * the build mode (whether ALLOW_UNTAGGED=1 or TAURI_CONFIG was set, never TAURI_CONFIG's value), the host, the tool
 * versions, the checks, and the SHA-256 of every file under <dir>. Its last line is the SHA-256 of manifest.json.
 *
 * RELEASE_PHASE=sign runs `verify` with that printed SHA-256. It refuses a manifest.json that is not a regular file or
 * does not hash to it before it reads anything in it. Then it fails unless the commit and version are the ones given,
 * the build was no rehearsal (unless ALLOW_UNTAGGED=1 is set for the sign too), every check passed, and every file
 * hashes to its recorded value with no file extra or missing.
 */
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join, relative } from "node:path";

/** The checks compile runs on the unsigned app. A manifest without each one as "pass" is refused. */
const CHECKS = ["e2e-harness", "build-machine-paths"] as const;
const MANIFEST = "manifest.json";

/** How the app was built. Either flag set makes it a rehearsal build, which a live sign refuses. */
type Mode = { allowUntagged: boolean; tauriConfig: boolean };

type Manifest = {
  commit: string;
  version: string;
  mode: Mode;
  host: string;
  tools: Record<string, string>;
  checks: Record<string, string>;
  files: Record<string, string>;
};

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/**
 * Every regular file under dir but the manifest, by its path relative to dir, as "<sha256> <permission bits in octal>".
 * The bits are part of the record, so a copy that drops an executable bit fails verify. A symlink or other entry fails.
 */
function hashes(dir: string): Record<string, string> {
  const out: [string, string][] = [];
  // Bun's recursive readdir follows symlinks, so the walk reads one folder at a time.
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      const name = relative(dir, path);
      if (entry.isDirectory()) walk(path);
      else if (!entry.isFile()) throw new Error(`${name} is not a regular file`);
      else if (name !== MANIFEST) out.push([name, `${sha256(readFileSync(path))} ${(statSync(path).mode & 0o777).toString(8)}`]);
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
  const mode = m.mode as Partial<Record<keyof Mode, unknown>> | undefined;
  if (typeof mode?.allowUntagged !== "boolean" || typeof mode.tauriConfig !== "boolean") {
    throw new Error(`${MANIFEST} does not record its build mode`);
  }
  return m as Manifest;
}

/** Stops with each problem on stderr. Nothing read from an untrusted manifest goes into these lines. */
function refuse(...problems: string[]): never {
  for (const p of problems) console.error(`unsigned: ${p}`);
  process.exit(1);
}

const [cmd, dir, commit, version, digest] = process.argv.slice(2);
if (!dir || !commit || !version || (cmd !== "write" && (cmd !== "verify" || !/^[0-9a-f]{64}$/.test(digest ?? "")))) {
  console.error("usage: unsigned-manifest.ts write <dir> <commit> <version>");
  console.error("       unsigned-manifest.ts verify <dir> <commit> <version> <manifest-sha256>");
  process.exit(2);
}

if (cmd === "write") {
  const manifest: Manifest = {
    commit,
    version,
    mode: { allowUntagged: process.env.ALLOW_UNTAGGED === "1", tauriConfig: Boolean(process.env.TAURI_CONFIG) },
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
  const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(dir, MANIFEST), bytes);
  console.log(`unsigned: ${Object.keys(manifest.files).length} files from ${manifest.host} at ${commit}`);
  // The signing Mac checks manifest.json against this line, which reaches it apart from the copied folder.
  console.log(`unsigned: manifest sha256 ${sha256(bytes)}`);
} else {
  const path = join(dir, MANIFEST);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) refuse(`${MANIFEST} is missing or not a regular file`);
  const bytes = readFileSync(path);
  const got = sha256(bytes);
  if (got !== digest) refuse(`${MANIFEST} hashes to ${got}, not ${digest}, the digest the compile printed`);
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString("utf8"));
  } catch {
    refuse(`${MANIFEST} is not valid JSON`);
  }
  const m = parse(raw);
  const problems: string[] = [];
  if (m.commit !== commit) problems.push(`it was built from ${m.commit}, not ${commit}`);
  if (m.version !== version) problems.push(`it is version ${m.version}, not ${version}`);
  if ((m.mode.allowUntagged || m.mode.tauriConfig) && process.env.ALLOW_UNTAGGED !== "1") {
    problems.push("it is a rehearsal build (ALLOW_UNTAGGED or TAURI_CONFIG was set), and this sign is no rehearsal");
  }
  for (const c of CHECKS) if (m.checks[c] !== "pass") problems.push(`the ${c} check did not pass on ${m.host}`);
  const disk = hashes(dir);
  for (const [name, hash] of Object.entries(m.files)) {
    // Own entries only: an `in` or plain index lookup also finds Object.prototype names such as `constructor`.
    if (!Object.hasOwn(disk, name)) problems.push(`${name} is missing`);
    else if (disk[name] !== hash) problems.push(`${name} differs from the build`);
  }
  for (const name of Object.keys(disk)) if (!Object.hasOwn(m.files, name)) problems.push(`${name} is not in the manifest`);
  if (problems.length > 0) refuse(...problems);
  console.log(`unsigned: ${Object.keys(disk).length} files match the build from ${m.host} at ${commit}`);
}

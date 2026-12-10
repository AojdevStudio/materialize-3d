#!/usr/bin/env bun
/**
 * Runs every TLA+ model in .github/flow-models.txt with the pinned everystate. The `Flow models` job
 * (.github/workflows/flow-models.yml) runs it on every pull request and every push to main.
 *
 *   bun scripts/ci/flow-models.ts [--list <path>]
 *
 * Each entry is a Model line, one Passes line, then one or more Fails lines. A Passes config must exit 0
 * after a search that found a state and left none on the queue. TLCSet("exit", TRUE) can stop a search
 * early with exit 0, so a bare exit 0 is not enough. Each Fails config must end in a violation, exit 11,
 * 12, or 13. A parse or config error is no violation, so it fails the entry. The job exits 1 when any
 * entry fails, and prints everystate's last lines for that run. A list with no entries also fails, so a
 * truncated list cannot turn the check green. Retiring every model means removing this job with the list.
 */

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const EVERYSTATE = {
  version: "0.4.3",
  url: "https://github.com/mattzcarey/everystate/releases/download",
  sha256: {
    "linux-x64": "26161aee384d53a5872574161ca1c841bc5609143b5cc676a7b37443fbafa28d",
    "linux-arm64": "563d074b2cc78e8f807742263ddba347a5b2e605d574f48cfd3674aaca6d4d05",
    "darwin-x64": "67873728983683c5baf6c092eb71647e25b68b1d6fa8860b7684ba318be1dfcc",
    "darwin-arm64": "0e66f2306b6160ca1460a8948db09131a993fa841cdd7e383569e2cbedf5933c",
  } as Record<string, string>,
};
const TIMEOUT_MS = 120_000;
/** The most output one run may write to each stream. A run that writes more is stopped and fails. */
const OUTPUT_BYTES = 64 * 1024 ** 2;
const VIOLATION = new Set([11, 12, 13]);

type Entry = { spec: string; passes: string; fails: string[] };

const { values } = parseArgs({ options: { list: { type: "string", default: ".github/flow-models.txt" } } });
const listPath = values.list;

/** The list's entries, or the reason it cannot be read. Blank lines and `#` lines are skipped. */
function parseList(text: string): Entry[] | string {
  const entries: Entry[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  for (const line of lines) {
    const m = line.match(/^(Model|Passes|Fails):\s*(\S+)$/);
    if (!m) return `a line is not Model, Passes, or Fails: ${JSON.stringify(line)}`;
    const [, label, path = ""] = m;
    const last = entries.at(-1);
    if (label === "Model") {
      if (last && last.fails.length === 0) return `Model ${last.spec} has no Fails line before the next Model.`;
      entries.push({ spec: path, passes: "", fails: [] });
    } else if (!last) return `${label} comes before any Model line.`;
    else if (label === "Passes") {
      if (last.passes) return `Model ${last.spec} has more than one Passes line.`;
      last.passes = path;
    } else {
      if (!last.passes) return `Model ${last.spec} needs its Passes line before its Fails lines.`;
      last.fails.push(path);
    }
  }
  const open = entries.at(-1);
  if (open && open.fails.length === 0) return `Model ${open.spec} needs one Passes line and at least one Fails line.`;
  return entries;
}

/** Downloads the pinned everystate into `root` and returns its path. Refuses a tarball whose sha256 differs from the pin. */
async function installEverystate(root: string): Promise<string> {
  const platform = `${process.platform}-${process.arch}`;
  const want = EVERYSTATE.sha256[platform];
  if (!want) throw new Error(`everystate ${EVERYSTATE.version} has no pinned build for ${platform}.`);
  const asset = `everystate-${platform}.tar.gz`;
  // GitHub's release host can fail one request, so a failed download gets one retry.
  const download = async (): Promise<Uint8Array> => {
    const res = await fetch(`${EVERYSTATE.url}/v${EVERYSTATE.version}/${asset}`);
    if (!res.ok) throw new Error(`downloading ${asset} answered ${res.status}.`);
    return new Uint8Array(await res.arrayBuffer());
  };
  const data = await download().catch(download);
  const got = new Bun.CryptoHasher("sha256").update(data).digest("hex");
  if (got !== want) throw new Error(`${asset} has sha256 ${got}, but the pin is ${want}. Nothing ran.`);
  const dir = join(root, `everystate-${EVERYSTATE.version}`);
  mkdirSync(dir, { recursive: true });
  const tarball = join(dir, asset);
  writeFileSync(tarball, data);
  const tar = Bun.spawnSync(["tar", "--no-same-owner", "-xzf", tarball, "-C", dir], { stdout: "pipe", stderr: "pipe" });
  if (tar.exitCode !== 0) throw new Error(`unpacking ${asset} failed: ${tar.stderr.toString().trim()}`);
  const binary = join(dir, "everystate");
  chmodSync(binary, 0o755);
  return binary;
}

/** The JSON object everystate ends stdout on with -json, when its last line is one. */
function resultLine(stdout: string): Record<string, unknown> | undefined {
  const last = stdout.trimEnd().split("\n").at(-1) ?? "";
  try {
    const parsed: unknown = JSON.parse(last);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Runs one config and says whether it ended as its line requires, with a short account for the log. */
function runConfig(binary: string, work: string, spec: string, config: string, mustHold: boolean): { ok: boolean; what: string; tail: string } {
  const proc = Bun.spawnSync([binary, "-json", "-config", config, spec], { cwd: work, stdout: "pipe", stderr: "pipe", timeout: TIMEOUT_MS, maxBuffer: OUTPUT_BYTES, killSignal: "SIGKILL" });
  const stdout = proc.stdout.toString();
  const tail = `${proc.stderr.toString()}${stdout}`.trimEnd().split("\n").slice(-15).map((l) => `  | ${l}`).join("\n");
  if (proc.exitCode === null) return { ok: false, what: `was stopped (${proc.signalCode ?? "killed"}, limits ${TIMEOUT_MS / 1000} s and ${OUTPUT_BYTES / 1024 ** 2} MB of output per stream)`, tail };
  const result = resultLine(stdout);
  const code = proc.exitCode;
  if (mustHold) {
    const searched = code === 0 && result?.status === "ok" && result.queue === 0 && typeof result.distinct === "number" && result.distinct > 0;
    return searched
      ? { ok: true, what: `holds (${String(result.distinct)} distinct states)`, tail }
      : { ok: false, what: `did not hold with a full search (exit ${code}, status ${String(result?.status)}, queue ${String(result?.queue)}, distinct ${String(result?.distinct)})`, tail };
  }
  const named = [result?.status, result?.name].filter((v): v is string => typeof v === "string").join(" on ");
  return VIOLATION.has(code)
    ? { ok: true, what: `breaks (exit ${code}${named ? `, ${named}` : ""})`, tail }
    : { ok: false, what: `did not end in a violation (exit ${code}${named ? `, ${named}` : ""}). A Fails config must exit 11, 12, or 13`, tail };
}

const listText = await Bun.file(listPath).text();
const entries = parseList(listText);
if (typeof entries === "string") {
  console.error(`::error file=${listPath}::${entries}`);
  process.exit(1);
}
if (entries.length === 0) {
  console.error(`::error file=${listPath}::${listPath} lists no models. A truncated list must not pass. To retire every model, remove this job too.`);
  process.exit(1);
}

const work = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "flow-models-"));
let failures = 0;
try {
  const binary = await installEverystate(work);
  console.log(`Flow models: everystate ${EVERYSTATE.version}, ${entries.length} entries from ${listPath}`);
  for (const entry of entries) {
    const spec = join(process.cwd(), entry.spec);
    const lines: string[] = [];
    let ok = true;
    const runs = [{ config: entry.passes, mustHold: true }, ...entry.fails.map((config) => ({ config, mustHold: false }))];
    for (const { config, mustHold } of runs) {
      const run = runConfig(binary, work, spec, join(process.cwd(), config), mustHold);
      lines.push(`${mustHold ? "Passes" : "Fails"} ${config} ${run.what}`);
      if (!run.ok) {
        ok = false;
        // Suspend workflow commands so a spec's output cannot write ::set-output or ::error lines.
        const token = crypto.randomUUID();
        console.log(`::stop-commands::${token}\n${run.tail}\n::${token}::`);
        break;
      }
    }
    if (!ok) failures++;
    console.log(`${ok ? "PASS" : "FAIL"} ${entry.spec}: ${lines.join(". ")}.`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`Flow models: ${entries.length} models, ${failures} failures`);
if (failures > 0) process.exit(1);

import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// The tests run the CLI as build-macos.sh does. Stand-ins for rustc, cargo, xcrun, and sw_vers let `write` run on
// any machine, and nothing here compiles.
const SCRIPT = join(import.meta.dir, "unsigned-manifest.ts");
const COMMIT = "a".repeat(40);
const VERSION = "9.9.9";
const root = mkdtempSync(join(tmpdir(), "unsigned-manifest-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const tools = join(root, "bin");
mkdirSync(tools);
for (const tool of ["rustc", "cargo", "xcrun", "sw_vers"]) {
  writeFileSync(join(tools, tool), `#!/bin/sh\necho "${tool} stand-in"\n`);
  chmodSync(join(tools, tool), 0o755);
}

const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
type Env = { ALLOW_UNTAGGED?: string; TAURI_CONFIG?: string };
// build-macos.sh runs the script with --no-env-file, so the tests do too. `cwd` places a stray .env beside it.
const cli = (args: string[], env: Env = {}, cwd = root, bunFlags = ["--no-env-file"]) => {
  const p = Bun.spawnSync([process.execPath, ...bunFlags, SCRIPT, ...args], { cwd, env: { PATH: `${tools}:/usr/bin:/bin`, ...env } });
  return { code: p.exitCode, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
};

/** A folder as compile leaves it, and the SHA-256 of its manifest.json, which compile prints. */
function compile(env: Env = {}) {
  const dir = mkdtempSync(join(root, "unsigned-"));
  const files = { "Materialize 3D.app/Contents/MacOS/materialize-3d": "app", "Materialize 3D.app/Contents/Info.plist": "plist", "frontend/index.html": "<html>" };
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  const run = cli(["write", dir, COMMIT, VERSION], env);
  expect(run.code).toBe(0);
  return { dir, run, digest: sha256(readFileSync(join(dir, "manifest.json"))) };
}

/** Rewrites manifest.json as a compile that recorded it so would have, and returns its new digest. */
function rewrite(dir: string, change: (m: Record<string, unknown>) => void) {
  const m = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as Record<string, unknown>;
  change(m);
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(m));
  return sha256(readFileSync(join(dir, "manifest.json")));
}

const verify = (dir: string, digest: string, env: Env = {}, commit = COMMIT, version = VERSION) =>
  cli(["verify", dir, commit, version, digest], env);
const refused = (r: ReturnType<typeof cli>) => expect(r.code).not.toBe(0);

describe("unsigned manifest", () => {
  test("write ends with the SHA-256 of the manifest it wrote", () => {
    const { run, digest } = compile();
    expect(run.stdout.trimEnd().split("\n").at(-1)).toBe(`unsigned: manifest sha256 ${digest}`);
  });

  test("a live build of the expected commit and version passes", () => {
    const { dir, digest } = compile();
    const r = verify(dir, digest);
    expect(r.stderr).toBe("");
    expect(r.code).toBe(0);
  });

  test("a manifest that does not hash to the printed digest is refused before it is read", () => {
    const { dir } = compile();
    refused(verify(dir, "0".repeat(64)));
  });

  test("a rehearsal build is refused by a live sign and passes a rehearsal sign", () => {
    for (const env of [{ ALLOW_UNTAGGED: "1" }, { TAURI_CONFIG: '{"plugins":{}}' }]) {
      const { dir, digest } = compile(env);
      refused(verify(dir, digest));
      expect(verify(dir, digest, { ALLOW_UNTAGGED: "1" }).code).toBe(0);
    }
  });

  test("the manifest records that TAURI_CONFIG was set, never its value", () => {
    const { dir } = compile({ TAURI_CONFIG: "secret-feed-config" });
    expect(readFileSync(join(dir, "manifest.json"), "utf8")).not.toContain("secret-feed-config");
  });

  test("a manifest with no build mode is refused", () => {
    const { dir } = compile();
    refused(verify(dir, rewrite(dir, (m) => delete m.mode)));
  });

  test("a build of another commit or version is refused", () => {
    const { dir, digest } = compile();
    refused(verify(dir, digest, {}, "b".repeat(40)));
    refused(verify(dir, digest, {}, COMMIT, "9.9.8"));
  });

  test("a failed check is refused", () => {
    const { dir } = compile();
    refused(verify(dir, rewrite(dir, (m) => ((m.checks as Record<string, string>)["e2e-harness"] = "fail"))));
  });

  test("a changed, extra, missing, or symlinked file is refused", () => {
    const app = "Materialize 3D.app/Contents/MacOS/materialize-3d";
    const tamper = [
      (dir: string) => writeFileSync(join(dir, app), "other app"),
      (dir: string) => writeFileSync(join(dir, "frontend/extra.js"), "x"),
      (dir: string) => unlinkSync(join(dir, app)),
      (dir: string) => {
        writeFileSync(join(root, "same-bytes"), "app");
        unlinkSync(join(dir, app));
        symlinkSync(join(root, "same-bytes"), join(dir, app));
      },
    ];
    for (const change of tamper) {
      const { dir, digest } = compile();
      change(dir);
      refused(verify(dir, digest));
    }
  });

  // CodeRabbit on #460: an `in` lookup also finds Object.prototype names, so an extra file named like one passed.
  test("an extra file named like an Object.prototype member is refused", () => {
    for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      const { dir, digest } = compile();
      writeFileSync(join(dir, name), "x");
      refused(verify(dir, digest));
    }
  });

  // Pullfrog on #460: a copy that drops an executable bit kept the same digest, and Blender starts its helper directly.
  test("a file whose permission bits changed is refused", () => {
    const { dir, digest } = compile();
    chmodSync(join(dir, "Materialize 3D.app/Contents/MacOS/materialize-3d"), 0o755);
    refused(verify(dir, digest));
  });

  // Pullfrog on #460: Bun loads .env files, so a stray ALLOW_UNTAGGED=1 there turned a live sign into a rehearsal sign.
  test("a .env beside the script never makes a live sign accept a rehearsal build", () => {
    const { dir, digest } = compile({ ALLOW_UNTAGGED: "1" });
    const cwd = mkdtempSync(join(root, "dotenv-"));
    writeFileSync(join(cwd, ".env.local"), "ALLOW_UNTAGGED=1\n");
    refused(cli(["verify", dir, COMMIT, VERSION, digest], {}, cwd));
    // build-macos.sh passes --no-env-file on both calls, which is what the line above relies on.
    const script = readFileSync(join(import.meta.dir, "build-macos.sh"), "utf8");
    expect(script.match(/bun --no-env-file scripts\/release\/unsigned-manifest\.ts (verify|write)/g)?.length).toBe(2);
  });

  test("a symlinked manifest is refused without reading what it points to", () => {
    const { dir } = compile();
    const target = join(root, "elsewhere");
    writeFileSync(target, "PRIVATETOKENdonotprint");
    unlinkSync(join(dir, "manifest.json"));
    symlinkSync(target, join(dir, "manifest.json"));
    const r = verify(dir, sha256("PRIVATETOKENdonotprint"));
    refused(r);
    expect(r.stderr).not.toContain("PRIVATETOKEN");
  });

  test("a manifest that is not JSON is refused without echoing its content", () => {
    const { dir } = compile();
    writeFileSync(join(dir, "manifest.json"), "PRIVATETOKENdonotprint");
    const r = verify(dir, sha256("PRIVATETOKENdonotprint"));
    refused(r);
    expect(r.stderr).not.toContain("PRIVATETOKEN");
  });
});

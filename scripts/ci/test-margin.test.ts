import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunTimes, nearLimit } from "./test-margin";

// A self-check of the time limit check, on real reports: each test below runs a small suite and reads what the runner
// wrote. So it fails when an update of bun or Vitest changes its report, not only when the check itself breaks.
const root = join(import.meta.dir, "../..");
let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "m3d-test-margin-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Runs a suite, which must pass. */
function run(command: string[], cwd: string, env: Record<string, string> = {}) {
  const { exitCode, stdout, stderr } = Bun.spawnSync(command, { cwd, env: { ...process.env, ...env } });
  if (exitCode !== 0) throw new Error(`${command.join(" ")} exited ${exitCode}\n${stdout}${stderr}`);
}

const named = (ran: { test: string; limit: number }[]) =>
  Object.fromEntries(ran.map(({ test, limit }) => [test.replace(/^.*? {2}/, ""), limit]));

test("a test past half its limit is named, worst first, and one at half is not", () => {
  const ran = [
    { test: "at half", ms: 2500, limit: 5000 },
    { test: "past half", ms: 2501, limit: 5000 },
    { test: "timed out", ms: 5002, limit: 5000 },
    { test: "slow with its own limit", ms: 9000, limit: 30_000 },
  ];
  expect(nearLimit(ran).map((t) => t.test)).toEqual(["timed out", "past half"]);
});

test("bun's report gives each test's time, and the test call at its line gives its limit", () => {
  writeFileSync(
    join(dir, "limits.test.ts"),
    `import { describe, test } from "bun:test";
const wait = 2_000;
test("none <&> \\"quoted\\"", () => {});
test("slow", () => Bun.sleep(1_200), wait);
test("sum", () => {}, wait * 2 + 1_000);
const timeout = 7_000;
test("option", () => {}, { timeout });
test("quoted option", () => {}, { "timeout": 7_100 });
test("option first", { timeout: 7_200 }, () => {});
test("other option", () => {}, { retry: 1 });
describe("nested", () => {
  test.each([
    1,
    2,
  ])("row %d", () => {}, 8_000);
  test(
    "on its own line",
    () => {},
    9_000,
  );
});
describe.skip("off", () => {
  test("never runs", () => {});
});
`,
  );
  const report = join(dir, "junit.xml");
  run([process.execPath, "test", "--reporter=junit", `--reporter-outfile=${report}`, "./limits.test.ts"], dir);
  const ran = bunTimes(readFileSync(report, "utf8"), dir);
  expect(named(ran)).toMatchObject({
    'none <&> "quoted"': 5000,
    slow: 2000,
    sum: 5000,
    option: 7000,
    "quoted option": 7100,
    "option first": 7200,
    "other option": 5000,
    "row 1": 8000,
    "row 2": 8000,
    "on its own line": 9000,
  });
  expect(nearLimit(ran).map((t) => t.test)).toEqual(["limits.test.ts:4  slow"]);
}, 30_000);

test.each([
  ['limitOf("odd")', 'limitOf("odd")'],
  ["{ ...options }", "...options"],
  ['{ ["time" + "out"]: 800 }', '["time" + "out"]: 800'],
  ["changing", "changing"],
])("a limit the check cannot read, %s, fails instead of passing as the default", (limit, named) => {
  writeFileSync(join(dir, "unread.test.ts"), `let changing = 10_000;\ntest("odd", () => {}, ${limit});\n`);
  const report = `<testcase name="odd" time="0.1" file="unread.test.ts" line="2" />`;
  expect(() => bunTimes(report, dir)).toThrow(`cannot read the limit \`${named}\` in unread.test.ts`);
});

test("the Vitest reporter writes each test's time and limit", async () => {
  writeFileSync(
    join(dir, "limits.vitest.ts"),
    `import { it } from "vitest";
it("none", () => {});
it("slow", () => new Promise((done) => setTimeout(done, 1_200)), 2_000);
it.skip("never runs", () => {});
`,
  );
  writeFileSync(join(dir, "vitest.config.mjs"), `export default { test: { include: ["*.vitest.ts"] } };\n`);
  const report = join(dir, "vitest.json");
  // From the repo, whose Vitest this is.
  run(["bunx", "vitest", "run", "--root", dir, `--reporter=${join(root, "scripts/ci/test-margin.ts")}`], root, {
    TEST_MARGIN_REPORT: report,
  });
  const ran = await Bun.file(report).json();
  expect(named(ran)).toEqual({ none: 5000, slow: 2000 });
  expect(nearLimit(ran).map((t) => t.test)).toEqual(["limits.vitest.ts  slow"]);
}, 30_000);

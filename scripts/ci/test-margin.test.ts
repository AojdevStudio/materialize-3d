import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bunTimes, nearLimit } from "./test-margin";

// A self-check of the time limit check, on real reports: each test below runs a small suite and reads what the runner
// wrote. So it fails when an update of bun or Vitest changes its report, not only when the check itself breaks.
const root = join(import.meta.dir, "../..");
let dir: string;
beforeAll(() => {
  // Inside the repo, so its Vitest resolves.
  dir = mkdtempSync(join(root, "node_modules/.test-margin-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Runs a suite in `dir`, which must pass. */
function run(command: string[], env: Record<string, string> = {}) {
  const { exitCode, stdout, stderr } = Bun.spawnSync(command, { cwd: dir, env: { ...process.env, ...env } });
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
test("option", () => {}, { timeout: 700 });
test("other option", () => {}, { retry: 1 });
describe("nested", () => {
  test.each([1, 2])("row %d", () => {}, 800);
});
describe.skip("off", () => {
  test("never runs", () => {});
});
`,
  );
  const report = join(dir, "junit.xml");
  run([process.execPath, "test", "--reporter=junit", `--reporter-outfile=${report}`, "./limits.test.ts"]);
  const ran = bunTimes(readFileSync(report, "utf8"), dir);
  expect(named(ran)).toMatchObject({
    'none <&> "quoted"': 5000,
    slow: 2000,
    sum: 5000,
    option: 700,
    "other option": 5000,
    "row 1": 800,
    "row 2": 800,
  });
  expect(nearLimit(ran).map((t) => t.test)).toEqual(["limits.test.ts:4  slow"]);
}, 30_000);

test("a limit the check cannot read fails, instead of passing as the default", () => {
  writeFileSync(join(dir, "unread.test.ts"), `test("odd", () => {}, limitOf("odd"));\n`);
  const report = `<testcase name="odd" time="0.1" file="unread.test.ts" line="1" />`;
  expect(() => bunTimes(report, dir)).toThrow('cannot read the limit `limitOf("odd")` in unread.test.ts');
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
  // Vitest skips node_modules, where this suite is, unless told not to.
  writeFileSync(join(dir, "vitest.config.mjs"), `export default { test: { include: ["*.vitest.ts"], exclude: [] } };\n`);
  const report = join(dir, "vitest.json");
  run(["bunx", "vitest", "run", "--root", dir, `--reporter=${join(root, "scripts/ci/test-margin.ts")}`], {
    TEST_MARGIN_REPORT: report,
  });
  const ran = await Bun.file(report).json();
  expect(named(ran)).toEqual({ none: 5000, slow: 2000 });
  expect(nearLimit(ran).map((t) => t.test)).toEqual(["limits.vitest.ts  slow"]);
}, 30_000);

// Fails when a test took more than half its time limit. scripts/ci/load-repro.sh runs it after each suite. A test that
// runs close to its limit passes on the pull request that adds it, then fails at random on later ones and on main
// (#476). To fix one, give it less to do, or its own limit when the work is what it proves. Never raise a global
// timeout instead: it hides the fault (#441).
//
//   bun scripts/ci/test-margin.ts <web|sidecar> <report>
//
// The sidecar's report is bun's JUnit file, which gives each test's line but not its limit, so the limit is read from
// the test call at that line. The web's report is written by this file's default export, a Vitest reporter, because
// Vitest's JUnit file gives neither and a reporter is told both. Vitest's time includes the test's own hooks.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import type { Reporter, TestModule } from "vitest/node";

/** One test that ran, in milliseconds. */
export interface Timed {
  test: string;
  ms: number;
  limit: number;
}

/** The limit of a bun test that sets none. No sidecar script or config changes it. */
const BUN_DEFAULT = 5000;

export const nearLimit = (ran: Timed[]) =>
  ran.filter(({ ms, limit }) => ms > limit / 2).sort((a, b) => b.ms / b.limit - a.ms / a.limit);

/** Vitest reporter: writes what each test took and its limit to the file `TEST_MARGIN_REPORT` names. */
export default class MarginReporter implements Reporter {
  onTestRunEnd(modules: readonly TestModule[]) {
    const ran = modules.flatMap((module) =>
      [...module.children.allTests()].flatMap((test): Timed[] => {
        const ms = test.diagnostic()?.duration;
        const limit = test.options.timeout;
        if (ms === undefined) return [];
        if (limit === undefined) throw new Error(`test-margin: Vitest gave no limit for ${test.fullName}`);
        return [{ test: `${module.relativeModuleId}  ${test.fullName}`, ms, limit }];
      }),
    );
    writeFileSync(process.env.TEST_MARGIN_REPORT!, JSON.stringify(ran));
  }
}

const nodes = (node: ts.Node): ts.Node[] => [node, ...node.getChildren().flatMap(nodes)];

/** The number an expression spells: a literal, a sum or product, or a same-file `const` of those. */
function value(node: ts.Expression, source: ts.SourceFile): number {
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (ts.isBinaryExpression(node)) {
    const [left, right] = [value(node.left, source), value(node.right, source)];
    if (node.operatorToken.kind === ts.SyntaxKind.PlusToken) return left + right;
    if (node.operatorToken.kind === ts.SyntaxKind.AsteriskToken) return left * right;
  }
  if (ts.isIdentifier(node)) {
    const set = nodes(source).filter(ts.isVariableDeclaration).filter(({ name }) => name.getText() === node.text);
    const constant = set.length === 1 && (set[0].parent.flags & ts.NodeFlags.Const) !== 0;
    if (constant && set[0].initializer) return value(set[0].initializer, source);
  }
  return unread(node, source);
}

/** A limit that cannot be read fails the check. Taken as the default, it could hide a slow test. */
function unread(node: ts.Node, source: ts.SourceFile): never {
  throw new Error(`test-margin: cannot read the limit \`${node.getText()}\` in ${source.fileName}. Write it as a number.`);
}

/** The limit of the test call whose name is on `line`, the line bun reports: a number, `{ timeout }`, or the default. */
export function limitAt(source: ts.SourceFile, line: number): number {
  const call = nodes(source)
    .filter(ts.isCallExpression)
    .find(
      ({ expression, arguments: [name, body] }) =>
        body !== undefined &&
        source.getLineAndCharacterOfPosition(name.getStart()).line + 1 === line &&
        /^(test|it)\b/.test(expression.getText()),
    );
  // No call there: a test that a library registered, such as Pi's storage conformance suite.
  if (!call) return BUN_DEFAULT;
  // Options may also come before the test's body.
  const own = ts.isObjectLiteralExpression(call.arguments[1]) ? call.arguments[1] : call.arguments[2];
  if (!own) return BUN_DEFAULT;
  if (!ts.isObjectLiteralExpression(own)) return value(own, source);
  for (const option of own.properties) {
    // A spread or a computed name could set the limit unseen.
    if (!option.name || ts.isComputedPropertyName(option.name)) return unread(option, source);
    if (option.name.text !== "timeout") continue;
    if (ts.isShorthandPropertyAssignment(option)) return value(option.name, source);
    return ts.isPropertyAssignment(option) ? value(option.initializer, source) : unread(option, source);
  }
  return BUN_DEFAULT;
}

const entities: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
const decode = (text: string) => text.replace(/&(lt|gt|quot|apos|amp);/g, (_, name: string) => entities[name]);

/** Each test in bun's JUnit report. `root` is the folder the suite ran in, which the report's paths start from. */
export function bunTimes(junit: string, root: string): Timed[] {
  const sources = new Map<string, ts.SourceFile>();
  return [...junit.matchAll(/<testcase ([^>]*)>/g)].map(([, text]) => {
    const { name, file, line, time } = Object.fromEntries(
      [...text.matchAll(/(\w+)="([^"]*)"/g)].map(([, key, raw]) => [key, decode(raw)]),
    );
    if (!name || !file || !time) throw new Error(`test-margin: bun's report has a test with no name, file, or time: ${text}`);
    // Bun gives no line for the tests of a skipped `describe`, which it reports as one that took no time.
    if (!line) return { test: `${file}  ${name}`, ms: Number(time) * 1000, limit: BUN_DEFAULT };
    let source = sources.get(file);
    if (!source) {
      source = ts.createSourceFile(file, readFileSync(join(root, file), "utf8"), ts.ScriptTarget.Latest, true);
      sources.set(file, source);
    }
    return { test: `${file}:${line}  ${name}`, ms: Number(time) * 1000, limit: limitAt(source, Number(line)) };
  });
}

if (import.meta.main) {
  const [suite, path] = process.argv.slice(2);
  if ((suite !== "web" && suite !== "sidecar") || !path) {
    console.error("usage: test-margin.ts <web|sidecar> <report>");
    process.exit(2);
  }
  const report = readFileSync(path, "utf8");
  const ran: Timed[] = suite === "web" ? JSON.parse(report) : bunTimes(report, join(import.meta.dir, "../../sidecar"));
  if (ran.length === 0) throw new Error("test-margin: the report names no test");
  const near = nearLimit(ran);
  for (const { test, ms, limit } of near)
    console.error(`test-margin: ${Math.round(ms)} of ${limit} ms (${Math.round((100 * ms) / limit)}%)  ${test}`);
  console.log(`test-margin: ${near.length} of ${ran.length} tests took more than half their limit`);
  if (near.length > 0) {
    console.error("test-margin: FAIL. Give each test above less to do, or its own limit. scripts/ci/test-margin.ts says why.");
    process.exit(1);
  }
}

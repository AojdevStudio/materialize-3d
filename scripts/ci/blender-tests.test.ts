import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, normalize } from "node:path";
import ts from "typescript";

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

const files = readdirSync(join(root, "sidecar/test"))
  .filter((file) => file.endsWith(".test.ts"))
  .map((file) => `sidecar/test/${file}`)
  .map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));
const gated = files.filter(({ text }) => text.includes("M3D_TEST_BLENDER")).map(({ path }) => path);

test(`every sidecar test that reads M3D_TEST_BLENDER runs after ${installer} in ${workflow}`, () => {
  expect(gated.length).toBeGreaterThan(0);
  expect(gated.filter((path) => !named.has(path))).toEqual([]);
});

// A sidecar test that asks for the Blender engine starts whatever `blender` its PATH finds. On the machine's own, a slow
// first start changes the answer between two checks (#489, #493). So outside a block that needs M3D_TEST_BLENDER, the
// PATH comes from this helper in sidecar/test/blender.ts, written where the check can read it: in the env of the
// `spawnSidecar` the test calls, or in a `process.env.PATH = ...` before the test asks `Engines` itself.
const helper = "stubBlender";

const nodes = (node: ts.Node): ts.Node[] => [node, ...node.getChildren().flatMap(nodes)];

/** What `pick` finds in the nearest statement before `node`, looking out through the blocks around it. */
function before<T>(node: ts.Node, pick: (statement: ts.Statement) => T | undefined): T | undefined {
  for (let at = node; at.parent; at = at.parent) {
    const block = at.parent;
    if (!ts.isBlock(block) && !ts.isSourceFile(block)) continue;
    const earlier = block.statements.filter((statement) => statement.end <= at.pos).reverse();
    for (const statement of earlier) {
      const found = pick(statement);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** The value a name was declared with, or the expression itself when it is not a name. */
const value = (node: ts.Expression | undefined): ts.Expression | undefined =>
  node === undefined || !ts.isIdentifier(node)
    ? node
    : before(node, (statement) =>
        ts.isVariableStatement(statement)
          ? statement.declarationList.declarations.find((made) => made.name.getText() === node.text)?.initializer
          : undefined,
      );

/** The value of `name` in an object literal or a name for one, written `name: value`, `"name": value` or `name`. */
function property(node: ts.Expression | undefined, name: string): ts.Expression | undefined {
  const object = value(node);
  if (object === undefined || !ts.isObjectLiteralExpression(object)) return undefined;
  const found = object.properties.find(
    ({ name: key }) => key !== undefined && (ts.isIdentifier(key) || ts.isStringLiteral(key)) && key.text === name,
  );
  if (found === undefined) return undefined;
  return ts.isPropertyAssignment(found) ? found.initializer : ts.isShorthandPropertyAssignment(found) ? found.name : undefined;
}

function isText(node: ts.Expression | undefined, ...texts: string[]): boolean {
  const text = value(node);
  return text !== undefined && ts.isStringLiteralLike(text) && texts.includes(text.text);
}
const calls = (node: ts.Expression | undefined, name: string): node is ts.CallExpression =>
  node !== undefined && ts.isCallExpression(node) && node.expression.getText() === name;

/** The PATH a call that asks for the Blender engine runs with, or undefined when `node` is not such a call. */
function blenderPath(node: ts.Node): { path: ts.Expression | undefined } | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
  const [first, second] = node.arguments;
  const method = node.expression.name.text;
  if (method === "call" && isText(first, "setup.check", "chat.send") && isText(property(second, "engine"), "blender")) {
    const app = value(node.expression.expression);
    return { path: calls(app, "spawnSidecar") ? property(property(app.arguments[3], "env"), "PATH") : undefined };
  }
  if ((method === "needs" || method === "ready") && isText(first, "blender")) {
    const path = before(node, (statement) =>
      ts.isExpressionStatement(statement) &&
      ts.isBinaryExpression(statement.expression) &&
      statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      statement.expression.left.getText() === "process.env.PATH"
        ? statement.expression.right
        : undefined,
    );
    return { path };
  }
  return undefined;
}

/** Whether a skip condition holds whenever M3D_TEST_BLENDER is unset: `<it> === undefined`, alone or beside an `||`. */
function skipsWithoutBlender(condition: ts.Expression | undefined): boolean {
  if (condition === undefined || !ts.isBinaryExpression(condition)) return false;
  const { left, operatorToken, right } = condition;
  if (operatorToken.kind === ts.SyntaxKind.BarBarToken) return skipsWithoutBlender(left) || skipsWithoutBlender(right);
  return (
    operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
    right.getText() === "undefined" &&
    value(left)?.getText() === "process.env.M3D_TEST_BLENDER"
  );
}

/** Whether `node` sits in a `describe.skipIf(...)(...)` or `test.skipIf(...)(...)` that needs M3D_TEST_BLENDER. */
const isGated = (node: ts.Node): boolean =>
  node.parent !== undefined &&
  ((ts.isCallExpression(node.parent) &&
    ts.isCallExpression(node.parent.expression) &&
    /^(describe|test|it)\.skipIf$/.test(node.parent.expression.expression.getText()) &&
    skipsWithoutBlender(node.parent.expression.arguments[0])) ||
    isGated(node.parent));

test(`a sidecar test that asks for the Blender engine without M3D_TEST_BLENDER takes its PATH from ${helper}`, () => {
  const asks = files.flatMap(({ path, text }) => {
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    return nodes(source).flatMap((node) => {
      const ask = blenderPath(node);
      if (ask === undefined || isGated(node)) return [];
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      return [{ at: `${path}:${line}: ${node.getText()}`, stubbed: calls(value(ask.path), helper) }];
    });
  });
  expect(asks.length).toBeGreaterThan(0);
  expect(asks.filter(({ stubbed }) => !stubbed).map(({ at }) => at)).toEqual([]);
});

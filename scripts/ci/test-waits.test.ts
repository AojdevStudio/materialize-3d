import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

// A sidecar test that polls with no cap, or waits longer than bun's 5 s default limit allows, goes red under CPU
// load with no code cause (#418, #476, #479). So a poll goes through `eventually` in sidecar/test/eventually.ts, which
// names the step that never came, and a test that waits for work passes its own limit. Never raise a global timeout
// instead: it hides the flake (#441).
const root = join(import.meta.dir, "../..");
const dir = "sidecar/test";
const helper = `${dir}/eventually.ts`;
/**
 * The waits that can run past bun's default limit: `eventually`, a file's `answered`, and the `.until` method of a
 * sidecar or event stream, each capped at 15 s or more. A same-file function that calls one waits too.
 */
const waits = ["eventually", "answered", ".until"];

const files = readdirSync(join(root, dir))
  .filter((file) => file.endsWith(".test.ts"))
  .map((file) => {
    const path = `${dir}/${file}`;
    const text = readFileSync(join(root, path), "utf8");
    return { path, source: ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true) };
  });

const nodes = (node: ts.Node): ts.Node[] => [node, ...node.getChildren().flatMap(nodes)];
const where = (source: ts.SourceFile, node: ts.Node) =>
  `${source.fileName}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
const firstLine = (node: ts.Node) => node.getText().split("\n")[0].trim();

/** `await Bun.sleep(...)`: a loop that sleeps this way polls. A sleep raced against a read is a cap, not a poll. */
const isSleep = (node: ts.Node) =>
  ts.isAwaitExpression(node) &&
  ts.isCallExpression(node.expression) &&
  node.expression.expression.getText() === "Bun.sleep";

const isLoop = (node: ts.Node): node is ts.IterationStatement =>
  ts.isWhileStatement(node) || ts.isDoStatement(node) || ts.isForStatement(node);

/** The callee's name: `name` for `name(...)`, `.name` for `object.name(...)`, else undefined. */
const called = (node: ts.Node) =>
  !ts.isCallExpression(node)
    ? undefined
    : ts.isIdentifier(node.expression)
      ? node.expression.text
      : ts.isPropertyAccessExpression(node.expression)
        ? `.${node.expression.name.text}`
        : undefined;

/** Every name in `source` that waits: the shared waits, and each same-file function that calls one, at any depth. */
function waiting(source: ts.SourceFile): Set<string> {
  const functions = nodes(source).flatMap((node): [string, ts.Node][] => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) return [[node.name.text, node.body]];
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    )
      return [[node.name.text, node.initializer.body]];
    return [];
  });
  const names = new Set(waits);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [name, body] of functions) {
      if (names.has(name) || !nodes(body).some((node) => names.has(called(node) ?? ""))) continue;
      names.add(name);
      grew = true;
    }
  }
  return names;
}

/**
 * `test(...)`, `it(...)`, `test.each(...)(...)`, `test.skipIf(...)(...)`: a call whose callee starts at test or it, and
 * whose callback is written inline or named.
 */
function isTest(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) return false;
  let callee: ts.Expression = node.expression;
  while (ts.isPropertyAccessExpression(callee) || ts.isCallExpression(callee)) callee = callee.expression;
  const body = node.arguments[1];
  return (
    ts.isIdentifier(callee) &&
    (callee.text === "test" || callee.text === "it") &&
    body !== undefined &&
    (ts.isArrowFunction(body) || ts.isFunctionExpression(body) || ts.isIdentifier(body))
  );
}

/** Whether a test's callback waits: an inline one that calls a wait, or a named one that is a wait. */
const waitsIn = (body: ts.Node, names: Set<string>) =>
  ts.isIdentifier(body) ? names.has(body.text) : nodes(body).some((node) => names.has(called(node) ?? ""));

test(`a sidecar test polls only through eventually in ${helper}`, () => {
  expect(files.length).toBeGreaterThan(0);
  const offenders = files.flatMap(({ source }) =>
    nodes(source)
      // The whole loop counts: a sleep in a `for` loop's condition or step polls too.
      .filter((node) => isLoop(node) && nodes(node).some(isSleep))
      .map((node) => `${where(source, node)}: ${firstLine(node)}`),
  );
  expect(offenders).toEqual([]);
});

test("a sidecar test that waits for work passes its own limit", () => {
  const offenders = files.flatMap(({ source }) => {
    const names = waiting(source);
    return nodes(source)
      .filter(isTest)
      .filter((call) => call.arguments.length < 3 && waitsIn(call.arguments[1], names))
      .map((call) => `${where(source, call)}: ${firstLine(call)}`);
  });
  expect(offenders).toEqual([]);
});

import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

// A web storage call throws on a full quota (`QuotaExceededError`) and when the webview refuses storage
// (`SecurityError`). Each throw that reached the UI broke it: consent that outlived a full quota and a consent sheet
// stuck open (#472), and a blank Studio window (#473, fixed in #478). So the window reaches storage only through
// `src/storage.ts`, whose calls never throw.
//
// The two pages' pre-paint theme scripts run before any module loads, so they cannot import the wrapper. Each of their
// storage uses must sit inside a `try` block.

const root = join(import.meta.dir, "../..");
const wrapper = "src/storage.ts";
const prePaint = ["index.html", "src/mobile/index.html"];

const codeFile = /\.[cm]?[jt]sx?$/;
const isTest = (file: string) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(file) || file.startsWith("src/tests/");

const sources = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
  .map((file) => join("src", file))
  .filter((file) => codeFile.test(file) && !isTest(file) && file !== wrapper);

const pages = [
  ...prePaint,
  ...readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
    .map((file) => join("src", file))
    .filter((file) => file.endsWith(".html") && !prePaint.includes(file)),
];

const names = new Set(["localStorage", "sessionStorage"]);

/** PostHog's config, whose storage-type keys name a storage for PostHog itself. Such a value reaches no storage. */
const postHogConfig = "src/analytics/analytics.ts";
const storageTypeKeys = new Set(["persistence", "opt_out_capturing_persistence_type"]);

/** A storage-type setting in PostHog's config, such as `persistence: 'localStorage'`. */
const isPostHogSetting = (node: ts.StringLiteralLike) =>
  node.getSourceFile().fileName === postHogConfig &&
  ts.isPropertyAssignment(node.parent) &&
  node.parent.initializer === node &&
  ts.isIdentifier(node.parent.name) &&
  storageTypeKeys.has(node.parent.name.text);

/**
 * Whether `node` names web storage: an identifier, or a string such as the key in `window['localStorage']` or
 * `Reflect.get(window, 'localStorage')`. Only a storage-type setting in PostHog's config may hold the name as a string.
 */
const namesStorage = (node: ts.Node) =>
  (ts.isIdentifier(node) && names.has(node.text)) ||
  (ts.isStringLiteralLike(node) && names.has(node.text) && !isPostHogSetting(node));

/**
 * Each use of `localStorage` or `sessionStorage` in `code`, with its line and whether a `catch` stops its throw. Only a
 * `try` with a `catch` counts, and a function body starts unguarded, since it can run after its `try` ended.
 */
function storageUses(name: string, code: string) {
  const source = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true);
  const uses: { line: number; guarded: boolean }[] = [];
  const visit = (node: ts.Node, guarded: boolean) => {
    if (namesStorage(node)) {
      uses.push({ line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, guarded });
    }
    const inside = ts.isFunctionLike(node) ? false : guarded;
    ts.forEachChild(node, (child) =>
      visit(child, inside || (ts.isTryStatement(node) && node.catchClause !== undefined && child === node.tryBlock)),
    );
  };
  visit(source, false);
  return uses;
}

/** The inline scripts of an HTML page, in any letter case. A script with `src` loads a module, which the source scan covers. */
const inlineScripts = (html: string) =>
  [...html.matchAll(/<script\b(?![^>]*\ssrc\s*=)[^>]*>([\s\S]*?)<\/script\s*>/gi)].map((match) => match[1]);

test("the scan reaches the app's source", () => {
  expect(sources).toContain("src/studio/StudioApp.tsx");
  expect(sources).toContain("src/mobile/remote.ts");
  expect(sources).not.toContain("src/studio/theme.test.ts");
  expect(storageUses("x.ts", "const a = localStorage.getItem('k') // sessionStorage")).toEqual([
    { line: 1, guarded: false },
  ]);
  expect(storageUses(postHogConfig, "posthog.init(k, { persistence: 'localStorage' })")).toEqual([]);
  for (const reach of ["const p = { persistence: 'localStorage' }", "window['localStorage']", "Reflect.get(window, 'sessionStorage')", "const { ['localStorage']: s } = window", "window[`localStorage`]", "const o = { k: 'localStorage' }"]) {
    expect(storageUses("x.ts", reach)).toEqual([{ line: 1, guarded: false }]);
  }
  expect(storageUses("x.js", "try { localStorage.getItem('k') } catch {}")).toEqual([{ line: 1, guarded: true }]);
  expect(storageUses("x.js", "try { localStorage.getItem('k') } finally {}")).toEqual([{ line: 1, guarded: false }]);
  expect(storageUses("x.js", "let r; try { r = () => localStorage.getItem('k') } catch {} r()")).toEqual([
    { line: 1, guarded: false },
  ]);
  expect(inlineScripts("<SCRIPT>a</SCRIPT><script data-src=x>b</script><script src=m.js></script>")).toEqual(["a", "b"]);
});

test(`only ${wrapper} touches web storage in the window's source`, () => {
  const found = sources.flatMap((file) =>
    storageUses(file, readFileSync(join(root, file), "utf8")).map(({ line }) => `${file}:${line}`),
  );
  expect(found).toEqual([]);
});

test("each pre-paint script holds its storage use in a try block", () => {
  const found = pages.flatMap((file) =>
    inlineScripts(readFileSync(join(root, file), "utf8")).flatMap((script, index) =>
      storageUses(`${file}#${index}.js`, script)
        .filter(({ guarded }) => !guarded || !prePaint.includes(file))
        .map(({ line }) => `${file} script ${index + 1}, line ${line}`),
    ),
  );
  expect(found).toEqual([]);
});

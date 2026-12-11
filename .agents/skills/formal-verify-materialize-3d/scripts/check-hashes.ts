// Fails when a file models/sources.sha256 covers no longer has its recorded hash,
// which means the code the TLA+ models describe changed since someone last
// confirmed the models against it. The formal-verification workflow and
// .review-gate both run it, so a stale hash fails before a push and in CI alike.
// It hashes with Bun, not sha256sum, because the gate also runs on macOS.
//   bun .agents/skills/formal-verify-materialize-3d/scripts/check-hashes.ts
import { join, relative } from "node:path";

const skill = join(import.meta.dir, "..");
const root = join(skill, "../../..");
const sources = join(skill, "models/sources.sha256");

// Decode strictly, as sha256sum reads bytes. A lenient decode turns a bad byte in
// a path into U+FFFD and drops a byte order mark, so a row could name another file.
// The kept mark fails the row pattern below, and a bad byte throws.
const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await Bun.file(sources).bytes());
const rows = text.split("\n").filter((line) => line !== "");
// An empty list would check nothing and pass.
if (rows.length === 0) {
  console.error(`${relative(root, sources)} lists no files.`);
  process.exit(1);
}

let failed = false;
for (const line of rows) {
  const row = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
  // A path must name a file inside the repo the plain way. join() folds `..`
  // and an absolute path into another file, which could match the hash by chance.
  if (row === null || row[2].split("/").some((s) => s === "" || s === "." || s === "..")) {
    console.error(`${relative(root, sources)} has a malformed row: ${line}`);
    process.exit(1);
  }
  const [, recorded, path] = row;
  const file = Bun.file(join(root, path));
  if (!(await file.exists())) {
    console.error(`${path} is missing`);
    failed = true;
    continue;
  }
  if (new Bun.CryptoHasher("sha256").update(await file.arrayBuffer()).digest("hex") !== recorded) {
    console.error(`${path} differs from its recorded hash`);
    failed = true;
  }
}
if (failed) {
  console.error(
    `Code the models describe changed. Follow "Does my change touch the models?" in ${relative(root, skill)}/SKILL.md, then record the new hashes.`,
  );
  process.exit(1);
}
console.log(`Every file in ${relative(root, sources)} matches its recorded hash.`);

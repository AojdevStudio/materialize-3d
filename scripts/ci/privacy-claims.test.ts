import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { $ } from 'bun'
import { ALLOWED_PROPERTIES, FEATURES, SCREENS } from '../../src/analytics/fields'

// The privacy page (site/src/privacy.tsx) makes claims about code in other folders. Reviewers caught five false
// claims in #467, #472 and #473, each after the code or the page moved on alone. These checks bind the page to the
// code where a static check can: each usage data field and each camera entry point needs a phrase on the page, the
// two camera usage strings must agree, and the files the claims rest on are pinned by hash, so a change to one fails
// until someone re-reads the page against it and records the new hash. A claim that is false when written, such as
// "at most one event after Off" in #472, passes all of this. The claims walk in
// .agents/skills/verify-materialize-3d/features/site.md maps each sentence to the recipe or check that shows it.

const root = join(import.meta.dir, '../..')
const read = (path: string) => Bun.file(join(root, path)).text()

/**
 * The visible text of the privacy page's main element: JSX comments and tags gone, runs of white space as one space.
 * A comment renders nothing, so a phrase kept only in one must not count as on the page.
 */
function pageText(source: string): string {
  const main = /<main[^>]*>([\s\S]*)<\/main>/.exec(source)
  if (main === null) throw new Error('site/src/privacy.tsx has no <main> element')
  return main[1]
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The phrase on the page that tells a reader each event property exists. Every name in ALLOWED_PROPERTIES needs one. */
const PROPERTY_PHRASES: Record<string, string> = {
  token: "the app's PostHog project key",
  distinct_id: 'a random id for the app',
  $process_person_profile: 'make no profile for the id',
  $geoip_disable: 'look up no location',
  site: 'which app sent it (iPhone and iPad, or Mac)',
  environment: 'the mode the app was built in (production or development)',
  release: 'the app version',
  screen: 'the screen or the feature',
  feature: 'the screen or the feature',
}

/** The phrase on the page that covers each screen a `screen_viewed` event may name. */
const SCREEN_PHRASES: Record<string, string> = {
  chats: 'when you open one of its screens',
  chat: 'when you open one of its screens',
  settings: 'when you open one of its screens',
  start: 'when you open one of its screens',
  setup: 'when you open one of its screens',
}

/** The phrase on the page for each feature a `feature_used` event may name. */
const FEATURE_PHRASES: Record<string, string> = {
  paired: 'The iPhone and iPad app also sends one when you pair it',
  message_sent: 'when your computer takes a message you sent',
  size_changed: 'The Mac app also sends one when you change a size of a part, without the size',
}

/** Names with no phrase, and phrases for names the list no longer holds. Both mean the page and the list split. */
function unmatched(names: readonly string[], phrases: Record<string, string>, text: string): string[] {
  const missing = names.filter((name) => !(name in phrases) || !text.includes(phrases[name])).map((name) => `${name}: no phrase on the page`)
  const stale = Object.keys(phrases).filter((name) => !names.includes(name)).map((name) => `${name}: mapped, but not in the list`)
  return [...missing, ...stale]
}

/**
 * Code that opens the camera on iOS: the barcode plugin's scan, and a file input, which offers Take Photo. A file input
 * counts in any spelling: `type="file"`, `type='file'`, `type={"file"}`, `type: 'file'`, `input.type = 'file'`, or
 * `input.setAttribute('type', 'file')`. These read the source, not a running app: a type built at run time, such as
 * `type={kind}`, is not seen. The pins on the files that hold camera code cover that case.
 */
const CAMERA_PATTERNS = {
  'scan(': /\bscan\(/g,
  'file input': /\btype\s*[=:]\s*\{?\s*(["'`])file\1|\bsetAttribute\(\s*(["'`])type\2\s*,\s*(["'`])file\3/g,
  getUserMedia: /getUserMedia/g,
  capture: /\bcapture\s*[=:]/g,
}

/** The camera uses the page names, and the entry points in src/mobile that each one covers. */
const CAMERA_USES = {
  'uses the camera to scan the pairing code your computer shows': ['src/mobile/Pairing.tsx scan(', 'src/mobile/Pairing.tsx file input'],
  'and to take a photo you add to a message': ['src/mobile/ReplyBox.tsx file input'],
}

// Bun's transpiler drops comments and prints code one way (`scan (` as `scan(`, JSX props as `type: "file"`), so the
// patterns read only code, and a comment that mentions a camera call adds no entry point.
const transpiler = new Bun.Transpiler({ loader: 'tsx', deadCodeElimination: false, trimUnusedImports: false })

/** Each camera entry point in the given files, as `<file> <pattern>`, once per occurrence in the code. */
function cameraEntryPoints(files: Record<string, string>): string[] {
  return Object.entries(files).flatMap(([file, source]) => {
    const code = transpiler.transformSync(source)
    return Object.entries(CAMERA_PATTERNS).flatMap(([name, pattern]) => (code.match(pattern) ?? []).map(() => `${file} ${name}`))
  })
}

async function mobileSources(): Promise<Record<string, string>> {
  const tracked = (await $`git ls-files -z src/mobile`.cwd(root).text()).split('\0')
  // Tests and the Playwright layout spec drive the app; they open no camera of their own.
  const shipped = tracked.filter((file) => /\.tsx?$/.test(file) && !/\.(test|spec|race\.test)\.tsx?$/.test(file) && !file.endsWith('Mock.ts'))
  return Object.fromEntries(await Promise.all(shipped.map(async (file) => [file, await read(file)] as const)))
}

test('every usage data field, screen, and feature has its phrase on the privacy page', async () => {
  const text = pageText(await read('site/src/privacy.tsx'))
  expect(unmatched(ALLOWED_PROPERTIES, PROPERTY_PHRASES, text)).toEqual([])
  expect(unmatched(SCREENS, SCREEN_PHRASES, text)).toEqual([])
  expect(unmatched(FEATURES, FEATURE_PHRASES, text)).toEqual([])
})

test('the camera entry points in src/mobile are the uses the privacy page names', async () => {
  const text = pageText(await read('site/src/privacy.tsx'))
  expect(Object.keys(CAMERA_USES).filter((use) => !text.includes(use))).toEqual([])
  const found = cameraEntryPoints(await mobileSources()).sort()
  expect(found).toEqual(Object.values(CAMERA_USES).flat().sort())
})

test("the iOS camera usage string in project.yml and Info.plist agree", async () => {
  const yml = /^\s*NSCameraUsageDescription:\s*(.+?)\s*$/m.exec(await read('src-mobile/gen/apple/project.yml'))
  const plist = /<key>NSCameraUsageDescription<\/key>\s*<string>([^<]*)<\/string>/.exec(await read('src-mobile/gen/apple/materialize-3d-mobile_iOS/Info.plist'))
  expect(yml?.[1]).toBeDefined()
  expect(plist?.[1]).toBe(yml?.[1])
})

const PINS = 'scripts/ci/privacy-claims.sha256'

/** The pinned files whose bytes differ from their recorded hash, or that are gone. */
async function stalePins(rows: string[]): Promise<string[]> {
  const stale: string[] = []
  for (const line of rows) {
    const row = /^([0-9a-f]{64}) [ *](.+)$/.exec(line)
    // A path names a file inside the repo the plain way, as check-hashes.ts requires.
    if (row === null || row[2].split('/').some((part) => part === '' || part === '.' || part === '..')) throw new Error(`${PINS} has a malformed row: ${line}`)
    const file = Bun.file(join(root, row[2]))
    if (!(await file.exists())) stale.push(`${row[2]} is missing`)
    else if (new Bun.CryptoHasher('sha256').update(await file.arrayBuffer()).digest('hex') !== row[1]) stale.push(`${row[2]} differs from its recorded hash`)
  }
  return stale
}

test('the files the privacy claims rest on match their recorded hashes', async () => {
  const rows = (await read(PINS)).split('\n').filter((line) => line !== '')
  // An empty list would check nothing and pass.
  expect(rows.length).toBeGreaterThan(0)
  const stale = await stalePins(rows)
  if (stale.length > 0)
    console.error(
      `A file the privacy page's claims rest on changed. Walk each claim in .agents/skills/verify-materialize-3d/features/site.md ("Privacy claims walk") against the change, fix the page or the code if they split, then record the new hashes from the repository root:\n  f=${PINS}; shasum -a 256 $(cut -c67- "$f") > "$f.new" && mv "$f.new" "$f"`,
    )
  expect(stale).toEqual([])
})

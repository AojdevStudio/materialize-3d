# Materialize 3D landing site

A single static page that explains the Materialize 3D chat studio and offers the Mac download. The download is the release named in `src/release.ts`. Vite, React, TypeScript, and plain CSS. It builds to plain files in `dist/` for any static host.

## Commands

```sh
bun install
bun run dev                               # local dev server
bun run build                             # type-check, then build to dist/
SITE_BASE=/materialize-3d/ bun run build  # build for a host that serves under a subpath
bunx playwright test                      # builds with SITE_BASE=/materialize-3d/ and tests the preview
```

The tests launch the installed Google Chrome with its sandbox on, not Playwright's bundled Chromium. Google Chrome must be in its standard location: `/Applications/Google Chrome.app` on macOS, `/opt/google/chrome` on Linux.

`SITE_BASE` sets the public path. Unset means the site is served from `/`.

## Release facts

Every release fact lives in `src/release.ts`: version, repository, releases, docs, and DMG URLs, the DMG SHA-256, the tested macOS text, the minimum macOS, the Bambu Studio build, and the architecture. These describe the published download, not the source on `main`. Edit that file, and the Bambu Studio build in `index.html`, only after a release is verified. A merge to `main` deploys the site, so an edit to `src/release.ts` goes live as soon as it merges. Merge it only after the release is verified.

The page says each release is signed and notarized by Apple, because `scripts/release/build-macos.sh` refuses to build a release without the signing and notarization credentials. The page never tells anyone to disable Gatekeeper.

## Design direction

The page is a scroll story Ossie picked: one 3D printer is the spine, and the scroll position drives everything. The printer is the show. The words over it say what the app is: a chat app where an agent designs a part and makes the print file. They never narrate the printer. In order, the stages are:

1. The printer, assembled, with the title and the download.
2. The teardown: twelve parts lift off top down, each with a numbered leader label. The words say what the app is.
3. The dive onto the build plate, where the agent's work ends.
4. The print: the right shelf of a dock mount prints layer by layer, and the readout counts Z height. The words say one chat made it.
5. The rewind, 13:58 back to 0:00. The studio's own trace card stands in for the words: the six steps of the agent's turn, a line leaving from the bottom at each step back (the slices, the assembly guide, the revision C adapter, the five parts, the drawing, params.json). The 3D view keeps the model clear of the card: below it on an upright screen, above the readout, and right of it on a wide screen. The model shrinks only when that space is too small. It ends on the studio's start screen with the request typed.
6. The end section: download, release facts, how it works, requirements, and install.

The footer ends with a legal line: the copyright, the blog, the privacy page, and the MIT license.

Light is the default, a paper-white page with oxblood as the one accent. The dark mode toggle is remembered in `localStorage` and uses true black with white text. All text is DOM text, and axe checks it in both themes.

The story lives in `src/story/`:

- `timeline.ts` is the stage table. Each row sets a stage's scroll length, its reduced-motion still, its rail stop, its readout, what tells it (its own copy or the trace card), its copy fades, and its agent log line. A rewind row's log line is also its trace step. The camera keys, the readout, and the trace card hang off the same stage ids. Everything is plain math on one number, the story position.
- `parts.ts` is the teardown table: each part's leader anchor, label side, and lift turn. The part order, the labels, and the printer's sizes come from `printer-parts.json`.
- `facts.ts` reads the dock mount's sizes from `dock-data.json` once. `assets.ts` loads the GLBs and the slice outlines once.
- `scene.ts` is the three.js scene. `director.ts` maps the scroll to the story position and writes the copy, labels, readout, trace card, and rail. `ScrollStory.tsx` renders all of it as DOM.

Short and narrow screens keep every line readable. Below 1024 px wide params.json moves beside the copy column. On a short screen the readout steps aside while a copy block it would cover is showing, and below 540 px tall it hides. A phone held sideways keeps the desktop arrangement with the phone type.

three.js, the models, and the slice outlines load in their own chunk after the page shows. The page draws only while the story position moves, so nothing repaints while the reader is still. Under reduced motion each stage is one still: the scroll steps from stage to stage, and nothing moves in between.

## The 3D models

`src/assets/story/` holds the models and their data. The scripts in `models/` make them, and rebuilding gives the same bytes. Run these from `site/models`, with Blender 5.2 and uv:

```sh
uv run --with manifold3d --with numpy python dock/dock_mesh.py   # dock-data.json, dock-slices.json, dock/meshes.json
blender -b --python blender/build_dock.py                         # dock.glb
blender -b --python blender/build_printer.py                      # printer.glb, printer-parts.json
blender -b --python blender/build_printer.py -- --render          # also Cycles stills in models/renders/
```

The printer has P2S proportions (392 x 406 x 478 mm, a 256 mm plate) and no logo or wordmark. The dock mount comes from the agent's own build scripts and params.json, copied into `models/dock/`. `dock/meshes.json` and `renders/` are build output and stay out of git.

## Fonts and third-party material

The page uses Inter from the app's own font file in `src/assets/fonts/` at the repository root. It is licensed under the SIL Open Font License 1.1. The license text with its copyright line is `Inter-OFL.txt` beside it, which the build ships and the page footer links to.

The 3D view uses three.js (MIT), installed as a package and bundled into the story chunk.

The trace card and the composer use Lucide line icons (ISC) from lucide-static 1.70.0. The trace icons are the files the studio ships in `src/assets/icons/` at the repository root, and the brand mark is the app's `src/assets/brand/mark-small-32.svg`, which `scripts/build-icons.sh` writes. The site reads them through the `@app` alias in `vite.config.ts`. The composer's icons are in this folder's `src/assets/icons/`. Each file keeps its license comment, which the build carries into the page. The repository's `THIRD_PARTY_NOTICES.md` holds the full license text.

## Search and sharing

`index.html` carries the description, the canonical URL, and the Open Graph and Twitter card tags. Every URL in them is absolute. The site's address is `SITE_URL` in `src/site.ts`, and the build writes it in place of `%SITE_URL%` in each page. The build also writes `robots.txt`, which allows all crawlers and names the sitemap, and `sitemap.xml`, which lists the page and the privacy page. The dev server serves the same two. Vite copies `public/` into the root of `dist/` as is. `og-image.png` there is the 1200 by 630 share image. Remake the image from the repository root with this command:

```sh
magick docs/images/studio-light.png -resize 1152x582 -background '#CFD0CF' -gravity center -extent 1200x630 -strip site/public/og-image.png
```

The tags and files go live with the next production deployment.

## Privacy page

`privacy.html` is the second page the build makes, with `src/privacy.tsx` as its entry. It shares the header and footer components with the landing page. The build writes `dist/privacy.html`, which Cloudflare Pages and `vite preview` both serve at `/privacy`. Each claim on it holds in the code: the site sets no cookies and loads no analytics, the theme toggle is the one thing it stores in the browser (`localStorage`), Cloudflare Pages hosts it, and the download links point at GitHub releases. Check them again before you add a script, a font host, or a form. The iPhone and iPad app section holds for `src/mobile` and `src-mobile/src`: the pairing sits in the iOS Keychain (`paired.rs`), a draft stays on the device until Send saves it on the computer (`outbox.ts`), Forget deletes the chat list and tries to delete the drafts, and a launch with no pairing sweeps what an unfinished Forget left (`drafts.rs`, `dropKeptChats` in `paired.ts`), the camera scans the pairing code or takes a photo for a message (`ChatScreen.tsx`), a photo reaches the computer only on Send in a paired chat, the demo sends nothing (`demo.ts`), and the app reaches only a `.ts.net` address it paired with and, once you pick Share, PostHog. The usage data section holds for `src/analytics/analytics.ts` and both apps: off until Share, since posthog-js starts with `opt_out_capturing_by_default`, a build with no PostHog key or no HTTPS host never asks or sends (`postHogConfig`), the ask is a sheet over a real pairing's chat list and the demo never asks or tracks (`MobileApp.tsx`), the Mac app's bar asks once any project's folder holds a model, such as one the agent wrote (`parts` in the sidecar's project status, `folderSummary` in `sidecar/src/folder.ts`), and `m3d.analytics.partBuilt` keeps that fact (`StudioApp.tsx`), its Settings, Privacy holds the switch (`Settings.tsx`), the events are `app_opened`, `screen_viewed`, and `feature_used` from the fixed lists in `analytics.ts`, `message_sent` counts a message the computer took (`sends` in `paired.ts`) or the sidecar took (`drafts.send` in `StudioApp.tsx`), `gate` is PostHog's `before_send` and rebuilds each event from `ALLOWED_PROPERTIES`, with `$process_person_profile` and `$geoip_disable` asking PostHog for no profile and no location, and Off removes the saved answer and id from `localStorage`, so a launch with full storage cannot bring them back, then runs `reset` and `opt_out_capturing`, which stop new events at once and replace the id. Each event goes alone as a beacon (`request_batching: false`, `transport: 'sendBeacon'`). Off stops new events at once. Events already being sent when it goes off can still finish. Each event also carries the project key (`token`), which the page names. Check them again before the app gains a network call, a stored value, or an event.

## Tests

Each test's title in `tests/site.spec.ts` says what it checks. `bunx playwright test --list` prints them.

The layout and label tests also save screenshots to `test-results/screens/`, which is gitignored. The tests never fetch GitHub. CI runs them in the `Landing site` job.

## Deploy

The site is the Cloudflare Pages project `materialize-3d`, served at https://materialize-3d.pages.dev. Cloudflare's Git connection builds and deploys it: every push to `main` deploys production, and every other branch gets a preview deployment. GitHub holds no Cloudflare credential.

The project's build settings in the Cloudflare dashboard:

| Setting | Value |
|---|---|
| Production branch | `main` |
| Root directory | `site` |
| Build command | `bun install --frozen-lockfile && bun run build` |
| Build output directory | `dist` |
| Environment variable | `BUN_VERSION` = `1.4.4`, the version CI pins |

Leave `SITE_BASE` unset, because Pages serves the site from `/`. Cloudflare runs no tests. The `Landing site` CI job runs the site tests on pull requests from this repository. It skips forks and Dependabot, and the merge rules do not require it.

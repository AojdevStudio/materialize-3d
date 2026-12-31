# Site

The landing site in `site/` is a static page that explains Materialize 3D and offers the Mac download, plus a privacy page at `/privacy`. The landing page is a scroll story built with three.js (`site/src/story/`): a 3D printer comes apart top down, the right shelf of a dock mount prints on its plate, and the story rewinds through the studio's trace card to its start screen with the request typed, then ends on the download. The words over the printer say what the app is. Its Playwright tests build it under the `/materialize-3d/` subpath, serve the preview, and check layout, links, keyboard focus, accessibility, and the release claims. Since PR 120 they run on the installed Google Chrome with its sandbox on, not on Playwright's bundled Chromium.

## Sub-features

- Each test's title in `site/tests/site.spec.ts` names what it covers. `bunx playwright test --list`, run from `site/`, prints them.
- The privacy page's claims. See [Privacy claims walk](#privacy-claims-walk). The privacy test in `site.spec.ts` compares the page to a copy of its own text, so it proves the copy did not move, not that the copy is true.

## How to get to it (user POV)

- A visitor opens the published page. For verification, the tests serve the production build at `http://127.0.0.1:<ephemeral-port>/materialize-3d/`.

## Driving it with wd.ts

`wd.ts` does not drive the site. Playwright does, from `site/`, with the Bun that CI pins:

```bash
cd site
bun install --frozen-lockfile
bunx playwright test
```

Preconditions:

- Google Chrome at its standard location: `/opt/google/chrome/chrome` on Linux, `/Applications/Google Chrome.app` on macOS. `channel: "chrome"` in `site/playwright.config.ts` looks only there.

- **dev-substrate (observed 2026-11-10).** With Bun 1.4.4 and Google Chrome 157.0.8103.50, all 28 tests pass in about 2.2 minutes with 4 workers.
- **aojdevlinux (observed 2026-11-24).** `site/playwright.config.ts` runs 2 workers. With Bun 1.4.4, all 34 tests passed six runs in a row in about 3 minutes each, at a load average of 23 to 38 on 16 cores. With 16 extra busy loops (load 40 to 63), 5 to 7 tests still time out, because the first 3D frame alone takes over 30 seconds. Run it with `TMPDIR=/tmp`, because Chrome fails with "Socket path too long" under a deep `TMPDIR`.
- **Ephemeral preview port (#448).** `site/tests/preview-server.ts` (Playwright `globalSetup`) builds `dist/` under `SITE_BASE=/materialize-3d/` and starts `vite` preview on `127.0.0.1` with `port: 0`, so concurrent gates on one host bind distinct loopback ports instead of colliding on 4173 or 14173.
- **CI.** The `Landing site` job runs on a self-hosted Mac (`runs-on: [self-hosted, macOS, ARM64, m3d-mac-vz]`) with its own Bun under the job's temp directory, see `.github/workflows/ci.yml`.

### Privacy claims walk

Walk this when `scripts/ci/privacy-claims.test.ts` fails on a hash, when a PR changes `site/src/privacy.tsx` or `site/privacy.html`, when a PR adds a script, a font host, a form, or a stored value to the site, or when a PR adds a network call, a stored value, an event, or a camera use to either app. The check catches a usage data field, screen, or feature with no phrase on the page, a camera entry point in `src/mobile` the page does not name, two iOS camera usage strings that differ, and a change to a file in `scripts/ci/privacy-claims.sha256`. It cannot catch a claim that is false when it is written, such as "at most one event after Off" in #472. Only this walk does.

1. Run `bun test scripts/ci/privacy-claims.test.ts` from the repository root. A hash failure names the changed files.
2. For each changed file, find the rows below that name it. Read each claim against the change, and run the check or recipe in its row. When the page itself changed, read every added or changed sentence, find the row for its claim whatever file that row names, and add a row when none fits. A new claim that the code does not hold, such as "at most one event after Off", passes every check here.
3. If a claim no longer holds, change the code or the page. A change to the page copy is user-visible: it needs its own PR with a screenshot, and `site/tests/site.spec.ts` must match the new copy.
4. Record the new hashes with the command the failure prints, and run the check again.

`src/studio/StudioApp.tsx` is not pinned, since most studio PRs change it. `bun run test:studio-usage` covers the bar's `m3d.analytics.partBuilt`. Studio tests send messages through `chat.send`, but none checks that a send tracks `message_sent`, so that is a manual check: in `send`, the `drafts.send` promise tracks `message_sent` only when it resolves to a project, which means the sidecar took the message.

| Claim on the page | Where it holds | What shows it |
|---|---|---|
| The page sets no cookies and runs no analytics. | `site/privacy.html` loads only `src/privacy.tsx`, and nothing under `site/src` sets `document.cookie` or loads a script. | `grep -rn "cookie\|posthog\|analytics" site/src site/*.html` finds only the page's own words. |
| It saves your light or dark choice in your browser. | `ThemeToggle.tsx` writes `THEME_KEY` (`site/src/site.ts`) to `localStorage`. | The privacy page tests in `site/tests/site.spec.ts`, dark theme. |
| Cloudflare hosts the page. Downloads come from GitHub. | `site/README.md`, Deploy. The download links point at GitHub releases. | `release claims match the release` and the link tests in `site.spec.ts`. |
| The app talks to your own computer, over your own Tailscale network. | `src-mobile/src/paired.rs` takes only a `.ts.net` pairing link. `src-mobile/src/remote.rs` keeps each request on the paired origin. | `cd src-mobile && cargo test --lib --locked` (`any_other_text_is_not_a_pairing_code`, the `remote.rs` origin tests). |
| It sends usage data only if you pick Share. Usage data is off unless you pick Share. Don't share, or no answer, keeps it off. | `opt_out_capturing_by_default` and `gate` in `src/analytics/analytics.ts`. | `bun run test:mobile-layout` and `bun run test:studio-usage`: "no request reaches PostHog before Share". `bun run test src/analytics`: "passes nothing while the person has not picked Share". |
| The pairing sits in the iOS Keychain, and the chat list on the device. | `src-mobile/src/paired.rs`, `src/mobile/paired.ts`. | `cargo test` in `src-mobile` (`a_forget_whose_keychain_delete_fails_changes_nothing`). |
| A message you write, and any photo you add, stays in the app until you tap Send. | `src/mobile/outbox.ts`. `src-mobile/src/drafts.rs` keeps the words and the photos in one file. | `src/mobile/MobileApp.test.tsx`: "turns Send on when the computer is back, and sends nothing until the person taps it". |
| If you back up your device, the backup can hold it too. | `src-mobile/src/lib.rs` keeps the drafts in the app's data folder, and nothing in `src-mobile` leaves that folder out of a backup. | Inferred from how iOS backs up an app's data folder, not tested, so the page says "can". |
| Your computer sends your messages and photos to the AI services chosen for each chat. | `userContent` in `sidecar/src/chat.ts`. A chat has a lead model and maybe a helper, which can be from two services, and either app can choose them. | `sidecar/test/attach.test.ts`: "that is a picture still goes to the model as a picture". |
| Forget deletes the pairing and the list, and tries to delete your unsent messages. | `forget` in `paired.rs`. `Drafts::remove` and `sweep` in `drafts.rs` ignore a failed delete, so the page says "tries". `dropKeptChats` in `paired.ts`. | `drafts.rs` tests (`a_sweep_keeps_only_the_current_pairing`). `MobileApp.test.tsx`: "drops a chat list that an unfinished Forget left when the launch finds no pairing". |
| A message or photo you sent can stay on your computer. | The sidecar keeps each chat. Nothing on the phone deletes it there. | Nothing to run. The page promises no delete. |
| The app uses the camera to scan the pairing code, and to take a photo you add to a message. | `scan(` and the picture input in `src/mobile/Pairing.tsx`, the photo input in `src/mobile/ReplyBox.tsx`. On iOS a file input offers Take Photo. `NSCameraUsageDescription` in `src-mobile/gen/apple/project.yml` and `Info.plist`. | `bun test scripts/ci/privacy-claims.test.ts` (camera entry points, camera usage strings, and the pins on both iOS files). `MobileApp.test.tsx`: "opens the photo chooser from a real button, which gives way to Cancel during pairing". No recipe opens the real camera: that needs an iPhone or iPad. |
| A photo goes to your computer when you tap Send. | `src/mobile/outbox.ts`. | `MobileApp.test.tsx`: "keeps Send off while a picked photo is read, then sends the words and the photo together". |
| In the demo, nothing leaves the device. The demo sends nothing. | `src/mobile/demo.ts`. | `src/mobile/demo.test.tsx`, and `bun run test:mobile-layout`: "the demo shows its banner on every screen, reaches nothing". |
| It sends only for things you do in a real pairing. | In `src/mobile/MobileApp.tsx`, `app_opened` is inside `if (computer)` at launch, `paired` follows a pairing, and `screen_viewed` and `message_sent` check `!demo`. | Manual: read each `analytics.track` in `src/mobile` and confirm it runs only under a real pairing. No test covers a launch with no pairing and Share already on, so a moved `app_opened` passes every test and trips only the `MobileApp.tsx` pin. |
| The iPhone and iPad app asks once you pair it, and never in the demo. | `MobileApp.tsx`, `src/analytics/UsageViews.tsx`. | `bun run test:mobile-layout`, usage data tests. |
| A message you sent before Forget can still report when your computer takes it. | `sends` in `src/mobile/paired.ts` counts the messages the computer took, and the callback in `src/mobile/MobileApp.tsx` tracks `message_sent` for each, outside the demo. | `src/mobile/usage.test.tsx`: "sends one message_sent event for each message the computer took". |
| The Mac app asks in a bar once a project holds a part. | `folderSummary` in `sidecar/src/folder.ts` counts what `isPart` in `sidecar/src/fileKinds.ts` calls a part, a model file by `model` in `src/studio/extensions.json`, `parts` in the project status, `StudioApp.tsx`. | `bun run test:studio-usage`: "the bar asks after a part built in a chat the person never opened". |
| A build made without a PostHog project never asks and sends nothing. | `postHogConfig` in `analytics.ts`, `src/mobile/usage.ts`, `src/studio/usage.ts`. | `bun run test src/analytics`: "gives a project only for a key and an https host". |
| The events and what each holds (name, screen or feature, app, mode, version, time, two random ids, project key). Never your messages or personal data. | `SCREENS`, `FEATURES` and `ALLOWED_PROPERTIES` in `src/analytics/fields.ts`. `gate` in `analytics.ts` rebuilds each event from them. | `bun test scripts/ci/privacy-claims.test.ts` (each name has its phrase). `bun run test src/analytics`: "keeps only allowed fields". Both usage specs: "Share sends only the allowed fields" (`expectOnlyAllowed` in `posthog.fixture.ts`). |
| The Mac app sends an event when you change a size of a part, without the size. | `rebuild` in `src/studio/sizeSession.ts` calls `onResized` with no value once the sidecar built the change, and `StudioApp.tsx` tracks `size_changed`. | `src/studio/sizeSession.test.ts`: "counts each change that was built". `bun run test:studio-usage`: "Share counts a size change without the size". |
| The apps ask PostHog to make no profile and look up no location. | `$process_person_profile: false` and `$geoip_disable: true` in `gate`. | `expectOnlyAllowed` checks both on every event. |
| Each app makes its random id on its own device. PostHog receives your network address. | posthog-js persistence `m3d.analytics` on the device. The address is how the internet works. | Nothing to run. |
| To turn it off, open Settings, Privacy in either app. | `Privacy` in `src/mobile/Settings.tsx`, and the Privacy part of Updates and privacy in `src/studio/Settings.tsx`. | [settings.md](settings.md), Privacy. Both usage specs: "Off stops new events and changes the id". |
| Off stops new events at once and replaces the random id. Events already being sent can still finish. | `choose(false)` in `analytics.ts`: it removes the saved answer and id, then runs `reset` and `opt_out_capturing`. `track` sends each event alone as a beacon. | Both usage specs: "Off stops new events and changes the id". `test:mobile-layout`: "an event that failed before Off is not sent again after it". No check bounds how many events finish after Off, so the page names no number. |
| Events sent before you turned it off stay with PostHog. | PostHog keeps what it received. | Nothing to run. |

## Gotchas

- The tests run `bun run build` themselves through Playwright's `globalSetup` (`site/tests/preview-server.ts`), so a stale `dist/` does not matter.
- `test-results/` and `node_modules/` are ignored, so a run leaves the tree clean.
- The release claims the tests check come from `site/src/release.ts`, which describes the last published release. It trails `package.json` while the next release is built.
- The 3D view renders with WebGL. Headless Chrome on Linux draws it in software (SwiftShader). Under load one frame can hold the page's main thread for 10 to 26 seconds. After each settled frame the story writes the scroll offset it shows to the canvas's `data-drawn`. The tests wait for it to equal `scrollY` before they measure.
- More workers do not finish sooner, because one software-drawn page keeps every core busy. They only stretch each test past its timeout.

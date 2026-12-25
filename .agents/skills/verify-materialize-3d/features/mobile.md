# Mobile

The iPhone and iPad window (`src/mobile`) opens on Designs after pairing. Designs, Library, and Settings share a tab bar on a phone and a sidebar on an iPad. Opening a design hides the navigation. A design shows its model above the chat in portrait and beside it in landscape. Tap **View model** for the full screen. An iPhone Duo is a wide, short phone when closed and a small tablet when open, by size alone. The composer holds the Lead and Helper role pickers. jsdom has no layout, so the Vitest tests in `src/mobile/*.test.tsx` cannot see whether any of this fits the screen. `src/mobile/layout.spec.ts` checks it in Google Chrome at real screen sizes, against the production mobile window build, with Rust and the paired computer faked inside the page.

## Sub-features

- Each test's title in `src/mobile/layout.spec.ts` names what it covers, once per size: 375x667, 390x844, 667x340 (a phone on its side), 820x1180 (a tablet), and an iPhone Duo's screens: 466x678 and 678x466 (both ways round) closed, 669x951 and 951x669 open. `bunx playwright test --config playwright.mobile.config.ts --list` prints them.
- Designs shows the Mac connection, the time of the last successful read, and each design’s standing and last activity. Refresh reads the list again. Offline, Check again retries the read. An older saved list has no sync time. A failed read keeps any rows on screen. Only a successful empty read shows Your first design.
- Tap Search designs. The field gets focus. Try part of a design name, then words in reverse order with different accents or case. Check that the newest match comes first and that the field and first row stay above the keyboard. Clear text restores every row. For a name with no match, tap Clear search. Back returns to the tab you searched from.
- Open Library. All models includes designs with parts or print files, newest first. Print files includes any design with a print file. Printed includes any design marked printed on the Mac, even while it is working. Use the arrow keys to change views. Check that the labels wrap at large text sizes. Browsing, switching views, and searching the design list must add no computer request, model download, or Library usage event.
- Scroll down in Print files and tap a tile. The model opens full screen. Close returns to the design. Back returns to Library at the same tile. Visit Settings and return. Print files stays selected until you choose another view or relaunch. On an open Duo, check the gap at the fold in landscape and scroll the grid below the fold in portrait.
- Check each empty view and tap Open designs. While the first read waits or fails, check for the same loading message or Load again button as on Designs. Take the Mac offline. Check that the last models stay visible with the offline line and Check again.
- Tap Filter designs, choose a standing, then tap Show results. Check the chip, count and rows. Open the sheet again. Close and Escape keep the last confirmed choice and return focus to Filter designs. Change the filter directly, remove the chip, or tap Show all designs. A row enters or leaves the results when its standing changes.
- Scroll through the results. Visit Settings and a design, then return to the same place. Offline, search and filter the saved list. Working includes rows that say Was working when last seen. With usage sharing on, neither action adds an event or sends the search text.
- On each size, swipe to the last of 40 designs (#358). Switch to Settings and back. The same row must stay above the bar and open with a tap. The bar hides above the keyboard. The large text check uses a long title in dark mode.
- At least 744 px wide and 600 px high, the sidebar lists up to four recent designs on all three tabs. Check that the usage question blocks the sidebar and returns focus to Designs. Open a recent design from Settings. A Duo with a clock strip keeps all three destinations below its clock. An upright open Duo uses the bottom bar.
- The role menus: with a picture in the draft and a 16-model catalog, every option of the Lead and Helper menus sits inside the viewport once a finger swipe scrolls the menu to it. This is the #368 bug on a phone on its side.
- The demo: Try a demo on the pairing screen opens the sample computer (`src/mobile/demo.ts`) with its banner on every screen. Library shows the Shelf bracket tile, its chat shows the bracket model, and Leave demo returns to pairing. The test also fails if the demo calls any Rust command after the launch's `paired_computer` or fetches anything but the model it holds. A phone on its side swipes the pairing screen to reach the button.
- Usage data: the build has a PostHog key and PostHog US Cloud as its host (`playwright.mobile.config.ts`), runs the real posthog-js, and every test answers each request to that host in the page, so nothing leaves the machine. With no answer, through the demo, the first pairing (a scan the fake device answers), the ask, Don't share, and a relaunch, no request reaches the host. After Share, each request holds one event with only the allowed fields. Off stops new requests, and Share again sends under a new id. An event whose request failed before Off is never sent again after it, since each event goes as one beacon that posthog-js never retries. These run as the iPhone's Safari with `navigator.webdriver` false, since posthog-js drops events from a browser a script drives. The other tests start with the ask answered.
- Open a design. Check its title, standing and icon against the list. While it works, check that the standing adds the newest running step and the line above the message box says you can keep writing. Disconnect the Mac. The draft status appears alongside the standing. Reconnect and check that only the standing remains.
- Read the Shelf bracket chat in the demo. Check for one Materialize 3D mark and name above the reply. Tap **See the steps**. Check the design name and standing, then open **Details** for the file and command. Tap **Return to chat**. The same message and button should be in reach.
- Open **See the steps so far** while the Mac works. Check that notes sit under their steps and adjacent identical steps show a count. Scroll up, open Details and wait for another step. It should appear without moving the reader. Check that the list announces changes politely. Back and Escape return focus to the button. Open an older turn and check its own steps.
- Check a stopped step and a failed step by their marks and words. A failed turn explains how to try again and keeps the error in Details. A sign-in or a retired model directs you to the Mac. The chat and steps show no model names, including for work a helper did. The role pickers still name the models.
- A model up to 10 MB loads with the design. For a larger file, check the name and size, then tap **Load the model**. A file over 64 MB never downloads. Check **Try again** after a failed read. With no model, the chat gets the extra room.
- Drag the preview. Tap **View model**. Check the same angle, the file row and **Reset view**. Close with **Close** or Escape. Focus returns to **View model**. The same canvas and one download cover both views.
- Scroll up and open the model full screen. Close it and check the same message. Repeat with a reply while the model covers the chat. The newest line must be in sight after Close. This checks #368.
- iPhone Duo: no control sits under the clock and camera on any screen, an open Duo splits a chat at the hinge, and a fold or a turn keeps the open chat, the draft, the viewer, and the reader's place. On a phone, the keyboard hides the preview. The same canvas returns when the keyboard closes. The message box and Send stay above the keyboard. The Duo sizes carry the safe area and the clock's box that the iOS 27.2 simulator gives the app.

## How to get to it (user POV)

- A person opens Materialize 3D on an iPhone or iPad that is already paired. Tap a row in Designs to open its chat. The back arrow returns to Designs. To open a model directly, tap Library and choose a tile. Close the model to read the chat. In Settings, Paired Mac shows the computer’s name.
- A person with no computer to pair, as App Review, taps Try a demo on the pairing screen.
- For verification, the tests serve the mobile build at `http://127.0.0.1:<port>/`, on a port the system says is free. The real app loads the same build in its iOS web view.

## Driving it with wd.ts

`wd.ts` does not drive the mobile window. Playwright does, from the checkout root, with the Bun that CI pins:

```bash
bun install --frozen-lockfile
bun run test:mobile-layout
```

Preconditions:

- Google Chrome at its standard location: `/opt/google/chrome/chrome` on Linux, `/Applications/Google Chrome.app` on macOS. `channel: 'chrome'` in `playwright.mobile.config.ts` looks only there.
- No fixed port. The config takes a free one and passes it to its workers in `M3D_MOBILE_PORT`, so runs in two worktrees do not collide.

- **aojdevlinux (observed 2026-11-27).** With Bun 1.4.4 and Google Chrome 156, all 12 tests pass in about 1 minute, build included. Run it with `TMPDIR=/tmp`, because Chrome fails with "Socket path too long" under a deep `TMPDIR`.
- **CI.** The `Mobile app checks` job runs it on a GitHub-hosted `ubuntu-latest` runner, after the mobile window build, see `.github/workflows/ci.yml`.
- **On a device or simulator.** These tests use Chrome, not the iOS web view, and they set the safe-area insets themselves (0, or the Duo's). The Dynamic Island cutout and the real WebKit layout need the simulator proof on a Mac: `scripts/mobile/layout-proof.sh`, whose header says how to run it.

## Gotchas

- The tests run `bun run build:mobile` themselves through Playwright's `webServer`, so a stale `dist-mobile/` does not matter.
- `fakeDevice` in the spec stands in for Rust (`window.__TAURI_INTERNALS__`) and for the computer (`fetch` of `m3dremote://`). It answers reads only. A Tauri command or a computer route the window starts to call fails the test until the fake learns it.
- A locator's own `tap` or `click`, and any `scrollTop` or `scrollIntoView` from a script, can scroll a box the page clips or a person cannot scroll, and hide a layout bug. The mouse wheel also scrolls a box with `touch-action: none`, which a finger cannot pan. The spec scrolls only with Chrome touch events, a finger that moves step by step (`swipeToTouch`), checks a target with `onScreen`, and taps it in place with `tapInPlace`. Keep new checks to that pattern.
- To prove a new check has teeth, put the old bug back on a scratch commit and watch it fail. On 2026-11-27, removing `overflow-y: auto` from `.mobile-chats` failed the chat list test at all four sizes. Removing the `.mobile .model-menu` cap failed the menu test at 375x667 and 667x340. A capped menu with `overflow-y: hidden`, which a person cannot scroll, failed the menu test at 375x667 and 667x340. Pullfrog added `touch-action: none`: on `.mobile-chats` it failed the chat list test at all four sizes, and on the menu it failed the menu test at 375x667 and 667x340. Chrome's `Input.synthesizeScrollGesture` moves nothing in headless Chrome, so a check built on it passes nothing and fails everything.
- **Duo insets (measured 2026-12-24, iOS 27.2 simulator, with a small native app).** Closed upright, closed with the camera on the right, and open on its side: right 84, bottom 34, top 0. Closed and turned the other way: left 84, right 0. Open, upright: top 82, bottom 34, right 0. In Split View the right half has right 84 and the left half has no side inset. The clock ends about 156 px down when closed and 100 px when open. A tap on it opens Control Center, so a control under it cannot be used.
- **The window's safe area.** Tao makes the window before iOS connects its scene, and such a window keeps the portrait insets after a turn. `src-mobile/gen/apple/Sources/materialize-3d-mobile/main.mm` sets the root view controller again to put that right. After a Tao update, turn a simulator on its side and check that the page keeps clear of the cutout or the clock.
- iOS slides the keyboard over the page and resizes only `visualViewport`, which `src/mobile/screen.ts` follows. Chrome has no keyboard, so the keyboard test stands in for that object. Check the real keyboard on a simulator.
- iPhone Safari enlarges the text of a wide page unless `text-size-adjust` is set. Chrome does not, so no test here sees it.
- A simulator build and `bun run test:mobile-layout` both write `dist-mobile/`. Run one at a time, or the usage data tests load a build with no PostHog key and fail.
- `test-results/` is ignored, so a run leaves the tree clean.

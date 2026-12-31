# Studio

The studio is the whole app. Each chat has a project folder and a conversation in the sidecar's store. On Linux, the verification run imports old chats and reads project files from `~/Materialize 3D/<date>-<slug>/`. The run's `XDG_CONFIG_HOME` has no `user-dirs.dirs`, so the app uses the home folder. The store lives in `<app data>/state/store.sqlite`. A macOS `e2e` build uses `<M3D_E2E_DATA_DIR>/projects/` and `<M3D_E2E_DATA_DIR>/state/`, respectively.

The sidecar, `Contents/MacOS/materialize-sidecar`, runs the agent through Pi Durable on the person's own inference login, with the app's own tools: `read`, `write`, and `edit` inside the project folder, `run` (uv), `slice` (the validated Bambu Studio, through Rust), and `helper` (the chat's helper model as a child task, offered only while the chat has one). The window has one title bar and no sidebar. Home leads with one design. An open design has four tabs in the title bar: Model, Conversation, Guide, and Files. Model shows the part with what to do next, and the build while a turn runs. HTML shows in a sandboxed frame, and STL, 3MF, GLB, and glTF in an orbit viewer.

## Sub-features

- `start-screen` leads with one design: the newest ready to print, or else one that is building, or else the newest. `recent` holds up to four more (`recent-<id>`), with `See all`. With no design yet it asks "What would you like to make?" with ideas that fill the box.
- `New design` in the title bar, or Command-N, opens the sheet with the `prompt` box, `attach`, the engine and model pickers, and `send`. Escape closes it and keeps the draft.
- `All designs` lists every design. `Design state` narrows them by Building, Ready to print, Model ready, Printed, or Draft, each with its count. `Search designs` narrows them to titles holding the typed text, in any letter case.
- A project whose folder was moved or deleted lists no files. The start screen and its chat show no error bar, the messages still read, and opening either does not make the folder again. A folder that is there and cannot be read still shows the error.
- `prompt` takes text, pasted pictures, and links. The text is saved as the project's draft a moment after typing stops, and comes back when the project opens. A file dropped on the window or chosen with `attach` (labeled Attach) shows in `attachments` and is copied to the project's `refs/` on send. A picture reaches the model as an image block. Any other file, such as a PDF, 3MF, or STL, reaches it as its path in the message.
- `model-picker` offers the newest version of each family for each signed-in provider. To add a release, prepend its ID and name in `sidecar/src/offered.ts`. Keep earlier rows and run `bun test test/catalog.test.ts` in `sidecar`. Check that a saved default and a chat from the previous version still use their original IDs. The button names the chosen model even before any sign-in. A saved model the list does not name shows its id. In the New design sheet a pick is the default the next project starts with. In a project it is saved for that project. The word Lead sits before it.
- `helper-picker` sits after the word Helper, beside `model-picker`. Its menu has "No helper" on top, then the same list as the lead's. With no helper it reads None. In a project a pick is saved for that project and applies from the next message. In the New design sheet it is the helper the next project starts with, for that send only: newest Astra while the Astra setting is on and Astra is offered, else None. When the composer is narrow, both pickers move to their own row above Attach and the send button.
- `handoff` is one entry in `messages` for each task the lead handed its helper, with `data-state` `running`, `done`, `failed`, or `stopped`. Its head reads "Lead [model] asked helper [model]" with the time the helper worked. Under a left rule it shows the task, then the helper's newest step and step count while it runs, the result once done, or a red `failed` flag and the reason. It ends the trace it was in and stays open when that trace folds. Reopening the chat brings it back, mid-run too. A lead alone, and an `astra` step from before pairs, make no `handoff`.
- `messages` shows committed chat lines only: agent text as Markdown (`.msg-agent`), each turn's tool steps in one `trace` (a `.trace-step` line per step, `.step-running` until its result is committed, and a `.trace-head` button that folds the lines to one summary line). A turn's print files show on Model, not in the chat. `working` shows while a turn runs (the running trace's head once the turn has a step), and `stop`, the primary button with a square icon, replaces `send`.
- `byline` heads each turn's reply with the mark and short name of the model it ran on, such as Opus 5.5. A model the short list does not name shows its id. A reply imported from before the store has none. The chat has no title bar.
- `setup-needed` shows on the start screen and in a chat while setup is needed again: the chosen model's sign-in is missing, a turn waits for a new sign-in, uv or a Python uv can run is missing, or Bambu Studio is gone. `Fix in setup` opens setup's Check your Mac, and Continue or `Back` returns to the same screen. While a sign-in, uv, or Python is missing, `prompt` says why (`Log in to an agent to send`, `Install uv to send`) and `send` stays disabled. A missing slicer leaves `send` on, and the banner stays away for the rest of the launch once setup went on without it. A model from a provider the app does not offer has no button, and the banner names the offered providers.
- `waiting` shows when a turn stopped on an error: the error and `Try again`. A turn that waits for a sign-in shows `setup-needed` instead, and goes on by itself once the login is saved.
- A turn cut off by quitting or a crash goes on from its last committed step when the app opens again.
- `engine-down` says why the engine stopped, on home and in a design, until it runs again.
- `model-tab`, `conversation-tab`, `guide-tab`, and `files-tab` switch the open design's view. Guide is disabled until the agent writes a `guide*.html` at the top of the project folder. A new design shows no tabs until its folder holds a file. Files in `refs/` never count as the model, guide, or a print file.
- Model while a turn runs shows the build: the time so far with `stop`, a headline of the work happening now, a bar that never runs back, the real steps with ticks, and `Show work log`. `build-placeholder` stands in until the first model file. The part then builds up on screen, and a changed file comes into the same view.
- Model after a turn shows the part, the agent's answer, the checks that ran, and `Make print file`. With a print file, `print-files` names it with its time, filament, printer, material, and layer height (`print-details`), and holds `open-in-bambu` and `Mark as printed`. When the part changed after the print file was made it reads `Print file out of date` and offers `Make new print file`. With two or more, a `Print file` menu picks one.
- `Adjust the sizes` opens `all-sizes-panel`, with a field, buttons, and a slider for each size in the design's `sizes.json`. A click on a `size-pill-<id>` on the part opens `single-size-panel`. A change rebuilds the part on this computer with uv, with no agent turn. `size-checks` lists what was checked again, `size-error` says why a change was refused and keeps the old part, and `size-stale` names the files that no longer match. A design without `sizes.json` offers to ask the agent for it (`sizes-unavailable`).
- `save-new-version` keeps the part as a version. An agent turn that changed the part keeps one by itself, and so does a message sent over a change that was not saved. `version-line` names the current version. Versions live in the project's `.m3d/versions/`, where neither the file list nor the phone sees them.
- `versions-button` shows once a design has two versions. It opens `compare-screen` with `compare-left`, `compare-right`, and `version-strip` (`version-card-<n>`). Turning one part turns the other. `restore-version-<n>` goes back, and keeps a change that was not saved as a version first.
- Conversation holds the chat beside the part. `conversation-version` names the version shown, and `Made Version <n>` under an answer shows the one it made.
- `files-tab` opens `files-list`, grouped into Model and print, Drawing and guide, and How it was made, with a preview beside it, `Reveal in Finder` (`Show in folder` on Linux), and `pop-out`, which opens the shown file in a window of its own, `pop-out-window`.
- `html-preview` is the iframe. `model-view` holds the orbit canvas.

## How to get to it (user POV)

- Open the app. On a fresh store, pass [setup](./setup.md) first. Home shows. Press `New design`, type a request, optionally attach a file, and press Enter or Send.
- Earlier designs are on home and in `All designs`. `Home` in a design's title bar goes back.

## Driving it with wd.ts

```bash
$S/wd.ts click '[data-testid^="recent-"]'          # the design home leads with
$S/wd.ts wait '[data-testid=project-screen]'
$S/wd.ts wait '.model-view[aria-busy=false] canvas' 30000
$S/wd.ts click 'text=Adjust the sizes'
$S/wd.ts click '[data-testid=all-sizes-panel] button[aria-label^="Larger"]'
$S/wd.ts wait '[data-testid=size-checks]' 60000    # rebuilt with uv, with no agent
$S/wd.ts wait '[data-testid=save-new-version]:not([disabled])' 30000
$S/wd.ts click '[data-testid=save-new-version]'
$S/wd.ts click '[data-testid=versions-button]'
$S/wd.ts wait '[data-testid=compare-screen]'
```

On macOS, drive it with `mac.ts` from an `e2e` build. Answer `Attach` with `mac.ts dialog <png>` before the click. A fresh data folder opens [setup](./setup.md), which asks for a login, uv, and Python, then the default model, before the start screen. That order is from the code (`src/studio/Setup.tsx`). `ANTHROPIC_TOKEN` and `ANTHROPIC_PROXY` are the host's proxy token and URL.

```bash
bun $S/mac.ts wait '[data-testid=setup]' 30000
bun $S/mac.ts click 'text=Use an API key or proxy'
bun $S/mac.ts type '[aria-label="API key or token"]' "$ANTHROPIC_TOKEN"
bun $S/mac.ts type '[aria-label="Proxy URL"]' "$ANTHROPIC_PROXY"
bun $S/mac.ts click 'text=Save'
# If the check names uv or Python, install it and click 'text=Check again'. Without Bambu Studio the button reads
# 'Continue without a slicer'.
bun $S/mac.ts wait '.setup-actions .primary:not([disabled])' 60000
bun $S/mac.ts click '.setup-actions .primary'
bun $S/mac.ts wait 'section[aria-label="Pick a model"] input[type=radio]:checked' 30000
bun $S/mac.ts click 'text=Continue'
# Your printer: Looks right on the printer Bambu Studio last used, or Save on the pick. Without Bambu Studio it passes.
bun $S/mac.ts wait 'section[aria-label="Your printer"] .setup-actions .primary' 30000
bun $S/mac.ts click 'section[aria-label="Your printer"] .setup-actions .primary'
bun $S/mac.ts wait 'section[aria-label="Ready"]' 30000
bun $S/mac.ts click 'text=Start a project'
bun $S/mac.ts wait '[data-testid=start-screen]' 30000
bun $S/mac.ts click '[aria-label="New design"]'
bun $S/mac.ts dialog "$HOME/fixtures/sketch.png"
bun $S/mac.ts click '[data-testid=attach]'
bun $S/mac.ts type '[data-testid=prompt]' 'Make a cable clip like in this sketch, then slice it to a 3MF'
bun $S/mac.ts wait '[data-testid=send]:not([disabled])' 20000
bun $S/mac.ts click '[data-testid=send]'
bun $S/mac.ts wait '[data-testid=working]' 20000
# A full job takes minutes. `print-files` appears once the slice writes the 3MF. One mac.ts wait is one
# HTTP request, which Bun ends after about five minutes, so a long wait goes in rounds.
for _ in 1 2 3 4; do bun $S/mac.ts wait '[data-testid=print-files]' 240000 && break; done
bun $S/mac.ts click '[data-testid=open-in-bambu]'
```

## Gotchas

- Preview pictures in a test must be the app's real `build/preview.png`, which holds four views. A plain stand-in hid a version card that showed all four squeezed together **(observed 2026-12-30)**.
- Only the real window shows the title bar buttons. `mac.ts shot` leaves them out, so check them with a picture of the window.
- On a Mac with sign-ins, launch the `e2e` build with a `HOME` of its own and an empty keychain in it, so it reads no real login **(observed 2026-12-30)**.
- The sidecar's stderr is in the app log, as `sidecar: <line>`. Its first line lists the agent's tools.
- The sidecar reads none of the host's agent setup or environment. A login made with `claude` or `codex` on the host does not reach it.
- `mac.ts` takes the same selectors as `wd.ts`: CSS, `xpath=`, and `text=`. It runs XPath through the page's `document.evaluate`.
- A `mac.ts wait` longer than about five minutes fails with "The operation timed out", because Bun's fetch ends the one request it makes **(observed 2026-11-07)**. Wait in rounds of four minutes.
- The WebKit snapshot from `mac.ts shot` includes the iframe and the WebGL canvas **(observed 2026-11-06)**.
- Bambu Studio's own window is outside the webview. Check its process with `pgrep -x BambuStudio` after Open in Bambu Studio.

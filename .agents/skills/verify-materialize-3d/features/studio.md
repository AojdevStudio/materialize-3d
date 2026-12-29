# Studio

The studio is the whole app. Each chat has a project folder and a conversation in the sidecar's store. On Linux, the verification run imports old chats and reads project files from `~/Materialize 3D/<date>-<slug>/`. The run's `XDG_CONFIG_HOME` has no `user-dirs.dirs`, so the app uses the home folder. The store lives in `<app data>/state/store.sqlite`. A macOS `e2e` build uses `<M3D_E2E_DATA_DIR>/projects/` and `<M3D_E2E_DATA_DIR>/state/`, respectively.

The sidecar, `Contents/MacOS/materialize-sidecar`, runs the agent through Pi Durable on the person's own inference login, with the app's own tools: `read`, `write`, and `edit` inside the project folder, `run` (uv), `slice` (the validated Bambu Studio, through Rust), and `helper` (the chat's helper model as a child task, offered only while the chat has one). The right panel has four views: Guide, Model, Drawing, and Files. HTML shows in a sandboxed frame, and STL, 3MF, and GLB in an orbit viewer. The newest guide, drawing, or model opens on its own. The Files tab lists every file, with Reveal in Finder and, for a 3MF, Open in Bambu Studio. The print files bar under the views opens the 3MF files in Bambu Studio.

## Sub-features

- `start-screen` holds "What are we making?", the `prompt` box, `attach`, `model-picker`, `helper-picker`, `send` (labeled Start), four suggestion chips that fill the box, and `recent` with the newest projects (`recent-<id>`).
- `prompt` takes text, pasted pictures, and links. The text is saved as the project's draft a moment after typing stops, and comes back when the project opens. A file dropped on the window or chosen with `attach` (labeled Attach) shows in `attachments` and is copied to the project's `refs/` on send. A picture reaches the model as an image block. Any other file, such as a PDF, 3MF, or STL, reaches it as its path in the message.
- `model-picker` offers the newest version of each family for each signed-in provider. To add a release, prepend its ID and name in `sidecar/src/offered.ts`. Keep earlier rows and run `bun test test/catalog.test.ts` in `sidecar`. Check that a saved default and a chat from the previous version still use their original IDs. The button names the chosen model even before any sign-in. A saved model the list does not name shows its id. On the start screen a pick is the default the next project starts with. In a project it is saved for that project. The word Lead sits before it.
- `helper-picker` sits after the word Helper, beside `model-picker`. Its menu has "No helper" on top, then the same list as the lead's. With no helper it reads None. In a project a pick is saved for that project and applies from the next message. On the start screen it is the helper the next project starts with, for that send only: newest Astra while the Astra setting is on and Astra is offered, else None. When the composer is narrow, both pickers move to their own row above Attach and the send button.
- `handoff` is one entry in `messages` for each task the lead handed its helper, with `data-state` `running`, `done`, `failed`, or `stopped`. Its head reads "Lead [model] asked helper [model]" with the time the helper worked. Under a left rule it shows the task, then the helper's newest step and step count while it runs, the result once done, or a red `failed` flag and the reason. It ends the trace it was in and stays open when that trace folds. Reopening the chat brings it back, mid-run too. A lead alone, and an `astra` step from before pairs, make no `handoff`.
- `messages` shows committed chat lines only: agent text as Markdown (`.msg-agent`), each turn's tool steps in one `trace` (a `.trace-step` line per step, `.step-running` until its result is committed, and a `.trace-head` button that folds the lines to one summary line). A turn's print files show in `print-files`, not in the chat. `working` shows while a turn runs (the running trace's head once the turn has a step), and `stop`, the primary button with a square icon, replaces `send`.
- Move a test project folder outside the projects folder between `wd.ts end` and `wd.ts session`. Its recent chip still opens the chat. The start screen has no error. In the chat, `.error-bar` says the files were moved or deleted. Check that the folder stays absent **(observed 2026-12-29)**.
- `byline` heads each turn's reply with the mark and short name of the model it ran on, such as Opus 5.5. A model the short list does not name shows its id. A reply imported from before the store has none. The chat has no title bar.
- `setup-needed` shows on the start screen and in a chat while setup is needed again: the chosen model's sign-in is missing, a turn waits for a new sign-in, uv or a Python uv can run is missing, or Bambu Studio is gone. `Fix in setup` opens setup's Check your Mac, and Continue or `Back` returns to the same screen. While a sign-in, uv, or Python is missing, `prompt` says why (`Log in to an agent to send`, `Install uv to send`) and `send` stays disabled. A missing slicer leaves `send` on, and the banner stays away for the rest of the launch once setup went on without it. A model from a provider the app does not offer has no button, and the banner names the offered providers.
- `waiting` shows when a turn stopped on an error: the error and `Try again`. A turn that waits for a sign-in shows `setup-needed` instead, and goes on by itself once the login is saved.
- A turn cut off by quitting or a crash goes on from its last committed step when the app opens again.
- `engine` in the sidebar shows the sidecar's version, or why it stopped.
- `projects-row` heads the sidebar's list with the count of every project. `Search projects`, the button beside `new-project`, opens a search field that narrows the list to titles holding the typed text, in any letter case. A group with no match hides. An empty field shows every project. Escape, or the button again, closes the field and shows every project.
- `printer` in the sidebar footer names the printer the next slice runs for, by its short model name, such as P2S for `Bambu Lab P2S 0.4 nozzle`. Its title holds the full preset name. It has no status dot, because the app does not talk to the printer.
- `guide-tab`, `model-tab`, `drawing-tab`, and `files-tab` switch the right panel's view. Guide shows the newest `guide*.html` at the top of the project folder, Drawing the newest `drawing*.html`, and Model the newest STL, GLB, or glTF, or the newest 3MF when there is none. Files in `refs/` never count. A view with nothing to show has its tab disabled. A project opens on Guide when it has a guide, or else on the first view with something to show.
- `files-tab` opens `files-list`, with "Print files" (the 3MF files outside `refs/`, the same ones `print-files` counts) above "All files". A file that belongs to no view opens inside Files, with `All files` to go back to the list.
- `pop-out` opens the shown file in a new window, whose page is `pop-out-window`. The file list has no `pop-out`.
- `print-files` counts the 3MF files outside `refs/`. `Reveal in Finder` (`Show in folder` on Linux) and `open-in-bambu` act on the newest. With two or more, `print-pick` opens a menu of them all.
- `html-preview` is the iframe. `model-view` holds the orbit canvas.

## How to get to it (user POV)

- Open the app. On a fresh store, pass [setup](./setup.md) first. The start screen shows. Type a request, optionally attach a file, and press Enter or Start.
- Earlier projects are in the left sidebar (`nav[aria-label=Projects]`). `new-project` returns to the start screen.

## Driving it with wd.ts

On Linux, if WebKitWebDriver reports a visible sidebar project as hidden, click it with the run's real pointer. Replace `<id>` with the project folder name. The second command prints the title when the row becomes current.

```bash
$S/wd.ts pointer-click '[data-testid="project-<id>"] .row-open'
$S/wd.ts attr '[data-testid="project-<id>"] .row-open[aria-current="true"]' title
```

On macOS, drive it with `mac.ts` from an `e2e` build. Answer `Attach` with `mac.ts dialog <png>` before the click. A fresh data folder opens [setup](./setup.md), which asks for a login, uv, and Python, then the default model, before the start screen. That order is from the code (`src/studio/Setup.tsx`). `ANTHROPIC_TOKEN` and `ANTHROPIC_PROXY` are the host's proxy token and URL.

```bash
bun $S/mac.ts wait '[data-testid=setup]' 30000
bun $S/mac.ts click 'text=Start setup'
bun $S/mac.ts click '[data-testid=check-claude] .setup-link'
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
bun $S/mac.ts dialog "$HOME/fixtures/sketch.png"
bun $S/mac.ts click 'text=Attach'
bun $S/mac.ts type '[data-testid=prompt]' 'Make a cable clip like in this sketch, then slice it to a 3MF'
bun $S/mac.ts wait '[data-testid=send]:not([disabled])' 20000
bun $S/mac.ts click '[data-testid=send]'
bun $S/mac.ts wait '[data-testid=working]' 20000
# A full job takes minutes. The print files bar appears once the slice writes the 3MF. One mac.ts wait is one
# HTTP request, which Bun ends after about five minutes, so a long wait goes in rounds.
for _ in 1 2 3 4; do bun $S/mac.ts wait '[data-testid=print-files]' 240000 && break; done
bun $S/mac.ts click '[data-testid=files-tab]'
bun $S/mac.ts click '[data-testid=files-list] button.primary'   # Open in Bambu Studio
```

## Gotchas

- The sidecar's stderr is in the app log, as `sidecar: <line>`. Its first line lists the agent's tools.
- The sidecar reads none of the host's agent setup or environment. A login made with `claude` or `codex` on the host does not reach it.
- `mac.ts` takes the same selectors as `wd.ts`: CSS, `xpath=`, and `text=`. It runs XPath through the page's `document.evaluate`.
- A `mac.ts wait` longer than about five minutes fails with "The operation timed out", because Bun's fetch ends the one request it makes **(observed 2026-11-07)**. Wait in rounds of four minutes.
- The WebKit snapshot from `mac.ts shot` includes the iframe and the WebGL canvas **(observed 2026-11-06)**.
- Bambu Studio's own window is outside the webview. Check its process with `pgrep -x BambuStudio` after Open in Bambu Studio.

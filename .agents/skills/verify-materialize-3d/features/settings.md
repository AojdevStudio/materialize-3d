# Settings

The gear in the title bar opens Settings in place of the studio. Settings has a nav on the left with four sections, and shows one at a time. Agents and models has the accounts, the default model for new designs, and the helper. Printer and tools has the print settings, Bambu Studio, uv, Python, and the projects folder. Phone and tablet pairs a device. Updates and privacy has the version, the appearance, and usage data. `Done` returns to the screen Settings was opened from.

## Sub-features

- `settings-open` is the gear. `settings` is the whole screen. The nav is `nav[aria-label="Settings"]`, and its current section has `aria-current="page"`.
- `settings-claude` and `settings-chatgpt` are the accounts, with `Sign in` or `Sign out`. Claude also has `Use a key`, which opens the `API key or token` and `Proxy URL` form.
- The default model is a radio list, `input[name=settings-model]`. A pick saves at once through `settings.set`.
- `#settings-astra` is the helper switch. It saves through `settings.set`. Without a ChatGPT sign-in it shows off and cannot change.
- `settings-printer` has a `select` for each of Printer, Nozzle, Filament, Plate, and Quality. A pick saves at once through `printer.set`. Without the validated Bambu Studio it shows the saved printer only.
- `settings-bambu`, `settings-uv`, and `settings-python` are the tools. A row that is not Ready has `Fix in setup`, which opens setup's check, as the [studio](./studio.md) banner does. `Back` in setup returns to the same section.
- `settings-folder` shows where projects live, with `Reveal`. Opening the section makes the folder when it is missing.
- Phone and tablet shows a pairing code as a QR image (`img[alt="Pairing code"]`, `pair-countdown`) when Tailscale Serve forwards an HTTPS address to the phone service, or else the command that sets Serve up. Each paired device is a `settings-device` row with `Forget`. The service and its routes are in `docs/adr/0001-mobile-service-over-tailscale-serve.md`.
- Appearance is Light, Dark, or Match the Mac.
- `#settings-usage` is the `Share usage data` switch, with `Privacy page`. It shows only in a build with `VITE_POSTHOG_KEY` and `VITE_POSTHOG_HOST`, and a build without them shows only the link. Off is the default. The switch is the same answer as the ask over the design (`.usage-ask`), which shows once a project holds a part. `bun run test:studio-usage` drives the production window build with the real posthog-js and Rust faked in the page (`src/studio/usage.spec.ts`).

## How to get to it (user POV)

- Finish [setup](./setup.md). On home or in a design, press the gear at the right of the title bar.

## Driving it with wd.ts

```bash
$S/wd.ts wait '[data-testid=start-screen]' 30000
$S/wd.ts click '[data-testid=settings-open]'
$S/wd.ts wait '[data-testid=settings]'
$S/wd.ts wait '[data-testid=settings-claude]'
$S/wd.ts click "xpath=//nav[@aria-label='Settings']/button[normalize-space()='Printer and tools']"
$S/wd.ts wait '[data-testid=settings-folder]'
$S/wd.ts click "xpath=//nav[@aria-label='Settings']/button[normalize-space()='Updates and privacy']"
$S/wd.ts wait 'text=Appearance'
$S/wd.ts click 'text=Done'
$S/wd.ts wait '[data-testid=start-screen]'
```

Prove a model pick saved by a relaunch: `$S/wd.ts end`, `$S/wd.ts session`, then open Settings again and read the checked radio.

## Phone and tablet

The sidecar's phone service listens on `127.0.0.1:47380`. On the Linux host, turn Serve on with `tailscale serve --bg --https=47380 http://127.0.0.1:47380` (the `ossie` user is the Tailscale operator there), press `Check again`, and the QR appears. `zbarimg --raw -q <shot>.png` reads its URL from a `wd.ts shot`. Pair from another tailnet node with `POST <origin>/api/v1/pair` and the code. Turn Serve off after with `tailscale serve --https=47380 off`, and check `tailscale serve status --json` shows what it showed before.

## Gotchas

- Settings reads its rows each time it opens, so a fix made in setup shows when `Back` or `Continue` returns to it.
- The Bambu Studio row stays Checking for the seconds Bambu Studio takes to answer `--help`.
- `Reveal` opens a window outside the webview. WebDriver cannot see it, so prove it with a desktop screenshot.

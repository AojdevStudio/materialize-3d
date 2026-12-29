# Settings

The gear in the sidebar footer opens Settings in place of the studio. Settings has its own nav on the left with seven sections: Agents and models, Slicer and printer, Build tools, Projects folder, Phone and tablet, Privacy, and [Updates](./updater.md). It shows one section at a time. Agents and models shows each sign-in's state, the default model new projects start with, and the Astra switch. Slicer and printer shows Bambu Studio's state and the chosen printer with `Change`. Build tools shows uv and Python. Projects folder shows where projects live, with `Reveal`. Phone and tablet shows a pairing code as a QR image when Tailscale Serve forwards an HTTPS address to the phone service, or else the command that sets Serve up, and the paired devices with `Forget`. A row that is not Ready has `Fix in setup`, which opens Check your Mac, as the [studio](./studio.md) banner does. `Change` opens setup's printer step. `Back` in setup returns to the same Settings section. `Close` returns to the screen Settings was opened from.

## Sub-features

- `settings-open` is the gear. `settings` is the whole screen. The nav is `nav[aria-label="Settings"]`, and its current section has `aria-current="page"`. The shown section is `section[aria-label="<section name>"]`.
- `settings-claude`, `settings-chatgpt`, `settings-bambu`, `settings-uv`, and `settings-python` are the rows. They use setup's check rules, so `.setup-status` and `.setup-detail` read the same as in [setup](./setup.md).
- The default model is a radio list, `input[name=settings-model]`, each with its short name (`.setup-name`) and one line on what it suits. A pick saves at once through `settings.set`. The start screen's model button shows the new pick after `Close`.
- `#settings-astra` is the Astra switch. It saves through `settings.set`. Without a ChatGPT sign-in it shows off, cannot change, and says `Needs a ChatGPT sign-in.`
- `settings-printer` holds the printer preset name, its filament, process, and plate, and `Change`, which opens setup's printer step.
- Projects folder shows the path in a `code` element. Opening it makes the folder when it is missing. `Reveal` opens the file manager at the folder.
- Phone and tablet has `section[aria-label="Pair a device"]` and `section[aria-label="Paired devices"]`. Without Serve, the first shows the setup command in a `code` element and `Check again`. With Serve, it shows `img[alt="Pairing code"]` and `New code`. Each paired device is a `settings-device` row with `Forget`. The service and its routes are in `docs/adr/0001-mobile-service-over-tailscale-serve.md`.
- Privacy has `#settings-usage`, the `Share usage data` switch, with `Privacy page`. It shows only in a build with `VITE_POSTHOG_KEY` and `VITE_POSTHOG_HOST`, and a build without them shows only the link. Off is the default. The switch is the same answer as the bar over the chat (`.usage-ask`), which asks once a project holds a part, such as one the agent built. `bun run test:studio-usage` drives the production window build with the real posthog-js and Rust faked in the page (`src/studio/usage.spec.ts`).

## How to get to it (user POV)

- Finish [setup](./setup.md). On the start screen or in a project, press the gear at the bottom left of the sidebar.

## Driving it with wd.ts

```bash
$S/wd.ts wait '[data-testid=start-screen]' 30000
$S/wd.ts click '[data-testid=settings-open]'
$S/wd.ts wait '[data-testid=settings]'
$S/wd.ts wait "xpath=//*[@data-testid='settings-claude']//*[normalize-space()='Ready']" 30000
$S/wd.ts click "xpath=//label[contains(@class,'settings-option')][.//*[contains(@class,'setup-name')][normalize-space()='Sonnet 5.5']]/input"
$S/wd.ts click "xpath=//nav[@aria-label='Settings']/button[normalize-space()='Slicer and printer']"
$S/wd.ts click "xpath=//*[@data-testid='settings-printer']//button[normalize-space()='Change']"
$S/wd.ts wait 'section[aria-label="Your printer"]'
$S/wd.ts click "xpath=//div[@class='setup-back']/button"
$S/wd.ts wait 'section[aria-label="Slicer and printer"]'
$S/wd.ts click 'text=Close'
$S/wd.ts wait '[data-testid=start-screen]'
```

Prove a model pick saved by a relaunch: `$S/wd.ts end`, `$S/wd.ts session`, then open Settings again and read the checked radio.

## Phone and tablet

The sidecar's phone service listens on `127.0.0.1:47380`. On the Linux host, turn Serve on with `tailscale serve --bg --https=47380 http://127.0.0.1:47380` (the `ossie` user is the Tailscale operator there), press `Check again`, and the QR appears. `zbarimg --raw -q <shot>.png` reads its URL from a `wd.ts shot`. Pair from another tailnet node with `POST <origin>/api/v1/pair` and the code. Turn Serve off after with `tailscale serve --https=47380 off`, and check `tailscale serve status --json` shows what it showed before.

## Gotchas

- Settings reads its rows each time it opens, so a fix made in setup shows when `Back` or `Continue` returns to it.
- The Bambu Studio row stays Checking for the seconds Bambu Studio takes to answer `--help`.
- `Change` opens setup's Your printer step. Going on there saves through `printer.set`, and the sidebar footer names the new printer once Settings closes.
- `Reveal` opens a window outside the webview. WebDriver cannot see it, so prove it with a desktop screenshot.

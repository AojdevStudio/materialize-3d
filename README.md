# Materialize 3D

Materialize 3D is a Mac app that makes 3D prints from a chat. You describe an object, and an agent writes the model, previews it, and slices it to a 3MF for your Bambu Lab printer. You open the 3MF in Bambu Studio and print from there.

**[Download for Mac (Apple Silicon)](https://github.com/AojdevStudio/materialize-3d/releases/latest)** · [Website](https://materialize-3d.pages.dev) · [Install guide](docs/install-macos.md) · [Docs](#docs) · [Issues](https://github.com/AojdevStudio/materialize-3d/issues)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/studio-dark.png">
  <img src="docs/images/studio-light.png" alt="The Materialize 3D studio window. A sidebar on the left lists projects. The chat in the middle explains how the agent made a two-part desk phone stand and lists the checks that passed. The right panel shows the Guide tab with a 3D view of the stand and step 2 of 3 of its assembly guide.">
</picture>

## How it works

1. **Describe.** Press **New design** and type what you want. Add a picture or a link if it helps.
2. **Make.** The agent works in the chat's own project folder, `~/Documents/Materialize 3D/<date>-<slug>/`. It writes and edits files there and runs its build and check scripts with [uv](https://docs.astral.sh/uv/).
3. **Look and adjust.** The part builds up on screen while the agent works. When it is ready, turn it, check its sizes, and change a size yourself with **Adjust the sizes**. Your Mac rebuilds the part with no message to the AI model. **Versions** keeps each change, so you can compare two and go back.
4. **Slice.** The agent slices STL parts with Bambu Studio, with the presets for the printer you pick in setup, into a print-ready 3MF.
5. **Print.** Click **Open in Bambu Studio**, check the plate, and print from Bambu Studio. Materialize 3D does not send jobs to the printer.

A design keeps its place. A turn that a quit or a crash cut off goes on from its last finished step when the app opens again.

## Requirements

The [install guide's requirements](docs/install-macos.md#requirements) list what the app needs: the Mac, the sign-in, uv and Python, the Bambu Studio build, and the printer. The guide also covers installation, Bambu Studio setup, and uninstalling.

## Docs

- [Install guide](docs/install-macos.md): install, update, set up Bambu Studio, and uninstall.
- [Release notes](docs/releases): what each version changes.
- [Release procedure](docs/releasing.md): how a Mac release is built, signed, and published.
- [Installed GUI checklist](docs/verify-on-mac.md): the acceptance test for an installed release.
- [CI runners](docs/ci-runners.md): which CI jobs run on GitHub-hosted runners and which run on our own Mac.

## Architecture

The app is a Tauri 2 window over a Bun sidecar. The sidecar runs the agent on Pi Durable and owns every chat in its own store. Rust starts the sidecar, forwards the window's calls to it, keeps sign-ins in the macOS Keychain, runs the Bambu Studio slice step, serves project files to the preview, and installs updates once no agent work is running.

## Build from source

You need [Bun](https://bun.sh) at the version CI pins in `.github/actions/setup-bun/action.yml`, Node.js 22.22.2 or a later 22, 24.15.0 or a later 24, or 26 or newer (`bun run test` runs Vitest on Node, and jsdom 31 needs one of these; CI uses Node 24), stable Rust, and on macOS the Xcode command line tools. On Linux, install the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/). Linux development builds also need a session D-Bus and an unlocked Secret Service, such as GNOME Keyring, to store sign-ins.

```bash
bun install
(cd sidecar && bun install)
scripts/build-sidecar.sh
bun tauri dev
```

Run the checks that CI runs:

```bash
bunx tsc --noEmit
bun run test
(cd sidecar && bunx tsc --noEmit && bun test)
(cd src-tauri && cargo test --lib --locked)
```

The test that slices with a real Bambu Studio is ignored by default. Point `BAMBU_STUDIO_CLI` at the Bambu Studio build that `VALIDATED_VERSIONS` names in `src-tauri/src/bambu/locate.rs`, and run `cargo test --lib --locked studio::slice -- --ignored`.

A development build is not an installed-release acceptance test. See the [release procedure](docs/releasing.md) and the [installed GUI checklist](docs/verify-on-mac.md).

## Roadmap

These are directions, not commitments or dates:

- more printers and nozzle sizes, each validated before it is offered;
- builds for Intel Macs, Windows, and Linux.

## Contributing

[Issues](https://github.com/AojdevStudio/materialize-3d/issues) and pull requests are welcome. Open an issue before large changes. CI uses GitHub-hosted runners and a [self-hosted Mac runner](docs/ci-runners.md). Jobs that require trusted execution skip fork and Dependabot pull requests.

## License

MIT. See [LICENSE](LICENSE). Bundled fonts keep their own licenses, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

The sidebar icons and the Attach icon are by [Streamline](https://www.streamlinehq.com), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The Claude and OpenAI marks in the model picker are trademarks of Anthropic and OpenAI, from [Simple Icons](https://simpleicons.org).

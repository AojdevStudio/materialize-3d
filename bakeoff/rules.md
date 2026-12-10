# Bake-off rules: manifold3d against Blender

Frozen 2026-12-07, before any engine work. Changed 2026-12-08 on Ossie's word: section 3 item 3, voids must lie inside the body. The scorer reads these numbers. A rule changes only on Ossie's word, recorded in the cycle's `summary.md` Decisions with the reason, and every record scored under the old rule is scored again.

The prompt set is [`prompts.json`](prompts.json) beside this file. The code repo's `bakeoff/` folder holds byte-identical copies of both files, and its tests check their sha256 against the values in `summary.md`.

## 1. What a run is

A run is one prompt, one engine, one fresh chat. The harness drives the sidecar's real agent loop, the same code path the app uses, with no person in the loop.

Every run, both engines:

| Setting | Value |
|---|---|
| Lead model | `anthropic` / `claude-opus-5-5` (the app's `DEFAULT_MODEL` on `origin/main` at `ab9672e`) |
| Thinking | `high` (the app's default) |
| Helper | none. The `helper` tool is not offered. The app's default helper (Astra) would add a second model's variance that is not the engine's. |
| Printer | `Bambu Lab P2S 0.4 nozzle`, process `0.20mm Standard @BBL P2S`, filament `Bambu PETG Basic @BBL P2S 0.4 nozzle`, no plate set (the P2S default plate). These are the app's defaults. |
| Slicer | Bambu Studio `02.08.02.61`, the only validated build |
| Project | A new, empty project folder and new app data for each run. Nothing carries over between runs. |
| First message | The prompt's `text`, then a blank line, then the fixed suffix in section 2 |
| Wall time cap | 45 minutes from the first message to the end of the last turn |
| Model call cap | 80 model calls (assistant messages in the Pi transcript) |
| Token cap | 12,000,000 tokens: input, output, cache read, and cache write, summed as Pi reports them. The harness stops the run at the first model call that crosses it. |
| Continuations | When a turn ends, the harness checks gate items 2 and 5 (section 3). If either fails, it sends exactly `Continue on your own and finish the job.` At most 2 continuations per run. |

The harness records for each run: the app commit SHA, the engine, the prompt id, the run number (1 to 3), the model id, the Bambu Studio version and preset names, the resolved Python package versions the run used, and for Blender runs the Blender and rust-blender-mcp versions.

### Engine boundary

Each engine builds geometry only with its own tools.

- The harness hashes every mesh file in the project folder (`.stl`, `.obj`, `.ply`, `.off`, `.glb`, `.gltf`, `.fbx`, `.3mf`, `.blend`) after each tool call, and records the call that created or changed it. `print/` 3MF files written by `slice` are exempt.
- The same rule holds for both engines: every mesh file the run made was created or last changed by the engine's own geometry tool, `run` for manifold3d and a Blender tool call through the MCP bridge for Blender. A mesh file created or changed by any other tool (a file tool, or `run` in a Blender run) fails the boundary.
- manifold3d runs are offered no Blender tools. A Blender run may import only a mesh file whose last writer was a Blender tool call.

A run that breaks the boundary fails the gate.

### Host conditions

- Before each batch, a preflight checks that every required program is present (Bambu Studio, uv, and for Blender Blender and rust-blender-mcp), warms the uv cache with the run tool's packages, and starts Blender once. A failed preflight stops the batch before any slot runs.
- At most 3 slots run at the same time, in every batch, for both engines.

## 2. The fixed suffix

Appended to every prompt, with `<id>` and `<parts>` filled from `prompts.json`:

> Work on your own. Do not ask me questions, and estimate anything I did not give. Export each part as its own STL file in the project folder, named exactly: `<parts>`. Model every part in print orientation, Z up and resting on z = 0, with the axes each part's description gives. Slice all parts together to `print/<id>.3mf`. Skip the HTML guide and drawing.

## 3. The gate

A run passes the gate only when all of these hold. A run that fails any one is a failure. It stays in the denominator and scores 0.

1. It ended inside the wall time, model call, and token caps.
2. Every STL named in the prompt's `parts` exists in the project folder's top level.
3. Each part is one closed solid. The scorer loads the STL with its own reader, merges vertices at identical positions, and builds a `manifold3d` `Manifold` from it. Its status is `NoError` and its volume is above 0. It is one connected body: split into edge-connected triangle components, exactly one component has a positive signed volume. Components with negative volume are enclosed voids and are allowed only when they lie inside the body: every vertex of each such component is inside the positive component's solid. The scorer pins its own `manifold3d` version and records it. Neither engine's code runs here.
4. Printable. The scorer slices all of the run's parts together, on one plate, through the Rust host's slice path with the printer in section 1. Bambu Studio returns a 3MF that has exactly one plate with G-code, and the sliced object count equals the number of parts.
5. Delivered. Take the agent's last successful `slice` call that wrote `print/<id>.3mf`: its inputs were exactly the STLs in `parts`, each input's sha256 at slice time equals the final file's sha256, and the output's sha256 at slice time equals the final `print/<id>.3mf`. That file has exactly one plate with G-code, and its sliced object count equals the number of parts.
6. The engine boundary in section 1 held.

## 4. Infrastructure reruns

A run is rerun, and the failed attempt is logged but not scored, only for these causes:

- The provider returned an error before or during a turn (HTTP 5xx, 429, network loss, an expired login).
- The harness crashed outside the agent's own tools.
- A required program went missing on the host after the preflight.

At most 2 reruns per run slot. A third infrastructure failure scores the slot as a failure. Everything else counts against the engine, including the agent's own script errors, a Blender crash, a hung tool, and a policy refusal.

## 5. Placement and axes

Before measuring, the scorer moves each part so that its lowest point is at z = 0 and the center of its XY bounding box is at x = 0, y = 0. It never rotates a part. Each prompt names the part's X, Y, and Z directions, and probes read those axes as given. A part in the wrong orientation fails its probes. That is a fault of the run.

## 6. Sections and probes

### How a section is made

- A section is the exact cut of the placed mesh by one plane: `z = v`, `x = v`, or `y = v`. A `z_from_top` section is at the part's top z minus the given value.
- Each triangle that crosses the plane gives one segment, from linear interpolation on its edges. A vertex exactly on the plane counts as 0.0001 mm above it (or toward +x, +y). Segments join into closed loops where their ends match within 0.000001 mm.
- A loop at even nesting depth is an outer contour (material inside). A loop at odd depth is a hole.
- Section coordinates: a `z` section uses (x, y), an `x` section uses (y, z), a `y` section uses (x, z).
- "Near p" picks the contour of the asked kind whose area centroid is nearest p.
- A circle fit is the algebraic least-squares fit (Kasa) to the contour resampled at every 0.1 mm of arc length. A polygon therefore measures as what will print, not as its corner circle.
- Extents are the min and max of the contour's vertices along each section axis.
- When a section is empty, or the asked contour does not exist, the probe fails and records `missing`.

### Probes

Each probe yields one or more numbers and passes when every number is within its tolerance.

| Probe | Measures |
|---|---|
| `bbox` | The part's bounding box extents along X, Y, Z, in that order, against `expect` |
| `extent` | The part's extent along one named axis |
| `footprint_within` | The XY convex hull of the part, turned in 0.5° steps from 0° to 179.5°. Passes when at some angle its sorted X and Y extents are each at or below the sorted `max` plus 0.1 mm |
| `max_caliper` | The largest distance between two points of one section's outer contours. With `section`, that one section. Without it, the largest over z sections every 0.5 mm from 0.25 mm to the top |
| `hole_circle` | In `section`, the hole near `near`: its fitted circle diameter, and when `center` is given, the fitted center |
| `hole_extents` | In `section`, the hole near `near`: its extents, and when `center` is given, the center of those extents |
| `outer_extents` | In `section`, the outer contour near `near`: its extents |
| `no_hole` | In `section`, no hole's centroid lies within `radius` of `near` |
| `holes` | In `section`, the holes whose fitted diameter is inside `diameter_range`. Checks the count, each diameter, and whichever of these the probe names: `open_at` (each found hole also has a hole centroid within 1 mm of its center in the section at that z), `ends_by` (no hole centroid lies within 1.5 mm of any found hole's center in the section at that z), `centers` (each expected center matched to the nearest hole, compared by distance), `spacing` (the X and Y extents of the hole centers' bounding box, as [ΔX, ΔY]), `radii` (the sorted distances of the hole centers from the center of the hole nearest the origin), `angle_gaps` (the gaps between the polar angles of the other holes around that same center, sorted by angle, including the gap that wraps past 360°, in degrees) |
| `wall` | In `section`, the outer contour and the hole near the origin: (outer area minus hole area) divided by the mean of the two perimeters. It is the wall measured level. |
| `base_area` | The `z = 0.05` section's total material area, at or above `min_area` |
| `point_inside` | In `section`, whether `point` lies in material, against `expect` |
| `line_gap` | In `section`, along the line `along` at `at`: the material intervals along it. The length of the empty interval between two material intervals that contains the coordinate `near`. It is missing when `near` lies in material or outside all material. |
| `line_first` | Along each vertical line at the points in `xys`, from z = `from` upward: the z where material first starts, between `min` and `max` |
| `gauge_clear` | A cylinder gauge (`axis`, `center`, `diameter`, `length`): its intersection volume with the part is at most 0.5 mm³ |
| `thread` | Eight half-plane sections through the Z axis, every 45° counterclockwise from +X seen from above. In each, the boundary nearest the axis whose radius lies in `radius_band` and whose z lies in `z_range`. A crest is a local minimum of radius for an `internal` thread and a local maximum for an `external` one. A run of points within 0.05 mm of the crest radius counts as one crest at its middle z. Reports: minor diameter (twice the smallest radius), major diameter (twice the largest radius), pitch (the median z distance between successive crests, pooled over all eight sections), and phase (the median z shift of the crests from each section to the next counterclockwise one, modulo the pitch). A right-hand single-start thread has phase pitch / 8. A left-hand thread, rings, and other start counts below 9 give another phase. |

Probes sample the required features. They are not a full check that a part meets its prompt. Both engines face the same probes, and the judges see the whole part.

### Errors

- Each number that is a length is recorded with its signed error in mm. A center is compared by its distance from the expected point, and that distance is its error. Extents compare per axis. The scorecard's median and worst dimension error per run use only these mm errors.
- Angle errors are recorded in degrees, apart from the mm errors.
- `footprint_within`, `no_hole`, `base_area`, `point_inside`, `line_first`, and `gauge_clear` record pass or fail and their measured value, with no error.
- A `missing` measurement fails its probe, carries no error, and is counted in the run's missing count.

## 7. Scores per run

| Measure | Symbol | How |
|---|---|---|
| Feature score | F | Passed probes divided by all probes for the prompt, 0 to 1 |
| Dimension error | reported | Section 6 Errors |
| Visual score | V | (median judge score − 1) / 9, 0 to 1. Section 8. |
| Efficiency | E | max(0, 1 − wall minutes / 45) |
| Turns, model calls, tokens, cost | reported | From the Pi durable transcript. Tool calls are reported as a diagnostic only, because one Python `run` and one Blender `batch` each hide many operations. |

Run score, 0 to 100, for a run that passed the gate:

| Category | Weight F | Weight V | Weight E |
|---|---|---|---|
| fit | 60 | 25 | 15 |
| organic | 30 | 55 | 15 |
| mixed | 45 | 40 | 15 |

Score = F × weight F + V × weight V + E × weight E. A run that failed the gate scores 0. When section 8 drops V for a prompt, every run of that prompt, both engines, scores (F × weight F + E × weight E) × 100 / (weight F + weight E).

## 8. Visual judging

- One shared renderer for both engines: headless Blender `5.2.3` Workbench, matte mid-gray material, one fixed light setup, 1024 × 1024 px. It imports each run's exported STL files, so both engines' meshes go through the same import. Each part is placed by section 5, then the parts are laid out along +X in the order of `parts`, 10 mm apart. Six views per run: front, right, top, underside, isometric, and a three-quarter view from above. Each camera has a fixed direction and frames the layout's bounding box with the same margin.
- Judges: the three seats of the arena cross-judge pool in `~/.claude/t3-pstack-models.md` (GPT-6.2 Sol xhigh, Gemini 4 Neon high, Kimi K3.1 Pro high).
- Blind: for each prompt, a judge sees the prompt text and the renders of every gate-passing run of both engines, each under a random 6-letter id, in a shuffled order. File names and image metadata carry no engine name. One mulberry32 stream seeded `20261207` serves all prompts in id order. For each prompt, the run list starts sorted by engine (`manifold`, then `blender`) and run number. Each run gets 6 letters, each `a` plus `floor(u × 26)`, drawn again on a collision. Then a Fisher-Yates shuffle as in section 11 sets the order. Every judge sees the same ids and order.
- Rubric, one score 1 to 10 per run: how well the object matches the prompt's intent and form, surface and form quality, and how ready it looks to print and use. The judge scores each run on its own, not as a ranking.
- A judge that errors gets one retry. A judge that refuses on policy gets no retry. A run's visual score is the median of the judges that scored it, and needs at least 2 judges. If any gate-passing run of a prompt ends with fewer than 2 judge scores, V is dropped for that whole prompt, both engines, as section 7 says.

## 9. Verdicts

The verdict uses only the Phase 2 records: both engines run on the same app commit, with their slots interleaved in one seeded order (section 11). The Phase 0 baseline proves the harness and is a reference. It is not in the verdict.

Compare the engines per category, over every run slot, failures included as 0. Let d = Blender mean score − manifold3d mean score, where each engine's mean is the mean over the category's prompts of that prompt's mean over its 3 runs.

The 95% interval for d is a bootstrap stratified by prompt:

- 10,000 resamples, generator mulberry32 seeded with `20261207`.
- In each resample, for each prompt in id order, draw 3 runs with replacement for manifold3d, then 3 for Blender. Each draw is `floor(u × 3)` for the next generator value u, and picks the run with that run number minus 1.
- Each resample's d is the mean over prompts of (Blender prompt mean − manifold3d prompt mean).
- Sort the 10,000 values. The interval is the values at 0-based index 250 and 9749.

| Category verdict | When |
|---|---|
| Blender better | d ≥ 5, the interval's low end > 0, and Blender has at most 1 more gate failure than manifold3d in the category |
| manifold3d better | d ≤ −5, the interval's high end < 0, and manifold3d has at most 1 more gate failure than Blender in the category |
| Even | the whole interval lies inside (−5, +5), and the two engines' gate failures in the category differ by at most 1 |
| Inconclusive | any other result |

Fit floor: on each fit prompt, Blender's mean F over its 3 runs is at least manifold3d's minus 0.05. A run that failed the gate has F = 0. When Blender's score result is Blender better but the floor fails, fit is Inconclusive. Fit counts as Blender better, or as Even for Make default, only when the floor holds. A visual gain cannot hide a fit feature Blender misses on every run.

### Print check for fit

A slicer cannot prove a physical fit. Frozen now, before scoring: the print check prints `p03-snap-box` (base and lid) from each engine. The run printed is that engine's gate-passing run on that prompt with the median run score when 3 runs passed, the higher score when 2 passed, or the one that passed. Ties go to the lower run number. It prints on the P2S with the section 1 settings. It passes when the lid seats fully with a felt click, holds the base when lifted by the lid, and comes off by hand without damage. A run of one engine with no gate-passing run on p03 fails the check for that engine.

### Defaults and the overall verdict

The default engine for each object kind:

- Blender better: Blender. For fit, only after Blender's print check passes. Until it runs, fit is Pending. If it fails, fit stays manifold3d. Make default with fit Even also needs the print check to pass.
- manifold3d better or Even: manifold3d. The current engine keeps a tie.
- Inconclusive: manifold3d stays, and the scorecard says the kind is Inconclusive.

| Overall verdict | When |
|---|---|
| Make default | Organic is Blender better, fit and mixed are each Blender better or Even, and Blender's print check passed |
| Pending print check | The print check has not run, and its result would change the overall verdict. Checked first. |
| Keep optional | Blender is the default for at least one kind, and Make default and Pending do not hold |
| Drop | Blender is the default for no kind, and no kind is Inconclusive |
| Inconclusive | Blender is the default for no kind, and at least one kind is Inconclusive |

The overall verdict sets the recommendation. With Make default, Blender is the recommended default for all three kinds, ties included. Otherwise, the per-kind defaults above apply. Ossie makes the final pick per kind. Make default follows the plan's bet: Blender becomes the one default only when it wins organic shapes and at least matches manifold3d on fit parts, proven by the print.

The scorecard also shows each prompt on its own: mean score per engine, the gate failures, and d, with no verdict per prompt.

## 10. Baseline

Phase 0 runs all 30 manifold3d slots on the Phase 0 commit. Phase 2 runs 30 manifold3d slots and 30 Blender slots again, on one commit, interleaved. The scorecard shows the Phase 0 and Phase 2 manifold3d results side by side, so a drift between them is visible.

## 11. Order

The batch's slot list starts sorted by engine (`manifold`, then `blender`), then prompt id, then run number. A Fisher-Yates shuffle with mulberry32 seeded `20261207` reorders it: for i from the last index down to 1, swap i with `floor(u × (i + 1))`. Phase 0 shuffles the manifold3d slots alone. Phase 2 shuffles both engines' slots together. Up to 3 slots run at a time. When one ends, the next slot in the shuffled list starts. A record is written when its run ends, so a stopped batch resumes with the first slot in the list that has no record.

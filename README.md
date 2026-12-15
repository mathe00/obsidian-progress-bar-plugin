<!-- README.md -->
<p align="center">
  <h1 align="center">📊 Interactive Progress Bar Plugin</h1>
</p>

<p align="center">
  <strong>Clickable progress bars inside Obsidian notes — click to advance, long-press to reset, keyboard accessible, saved per day.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/github/license/mathe00/obsidian-progress-bar-plugin?style=flat-square" /></a>
  <a href="#compatibility"><img alt="Requires Obsidian 1.4.0 or newer" src="https://img.shields.io/badge/Obsidian-%3E%3D%201.4.0-blue?style=flat-square" /></a>
  <a href="#compatibility"><img alt="Platforms: desktop and mobile" src="https://img.shields.io/badge/platforms-desktop%20%2B%20mobile-lightgrey.svg?style=flat-square" /></a>
</p>

> Add interactive progress bars to your Obsidian notes to track habits, water intake, reading goals, workouts, and project milestones — updated by clicking the bar, with per-day persistence and full keyboard support.

[![Progress bars rendered in an Obsidian note](assets/screenshots/progress-bars.png)](assets/screenshots/progress-bars.png)

**Quick links:** [Installation](#installation) · [Quick Start](#quick-start) · [Usage](#usage) · [License](#license)

---

<a id="tldr"></a>

## 📌 TL;DR

- Write an `` ```progress-bar `` code block (or run **Insert progress bar** from the command palette) and get a clickable bar.
- **Click / tap** to advance by `increment`, **right-click / long-press / Home** to reset (with an **Undo** toast), arrow keys to adjust when focused.
- Progress is remembered **per bar, per note, per local day** in `progressBarMemory.json` through the vault adapter — desktop and mobile alike.
- No dependencies at runtime: settings and per-bar options only, in typed text fields validated before saving.

---

## 📑 Table of Contents

- [TL;DR](#tldr)
- [Description](#description)
- [Key Features](#key-features)
- [Examples](#examples)
- [Screenshots](#screenshots)
- [Installation](#installation)
- [Quick Start](#quick-start)
- [Usage](#usage)
- [Architecture](#architecture)
- [Compatibility](#compatibility)
- [Known Limitations](#known-limitations)
- [Contributing](#contributing)
- [Acknowledgments](#acknowledgments)
- [License](#license)

---

<a id="description"></a>

## 📝 Description

Track goals directly where you take notes: this plugin renders every `` ```progress-bar `` code block as an interactive bar you can click to log progress as it happens — a glass of water, a chapter finished, a workout set done. Each bar keeps its own value for today, resets at local midnight, and can be reset manually at any time with an undoable gesture. Bars are real slider widgets: they can be tabbed to, driven with arrow keys, and announced by screen readers, and they honour `prefers-reduced-motion`.

---

<a id="key-features"></a>

## ✨ Key Features

| Feature | Details |
|---|---|
| Click to progress | Anywhere on the track advances by the bar's `increment` (tap works too) |
| Reset with safety net | Right-click, long-press, or Home resets to 0 — with an **Undo** toast, never silent data loss |
| Keyboard & screen-reader ready | Slider semantics (`tabindex`, `aria-valuenow/min/max`, rendered `aria-label`), arrow keys, `aria-live` legend |
| Per-day persistence | One entry per `<note>-<bar>` per local day, stored via the vault adapter (desktop + mobile) |
| One-command insert | **Insert progress bar** from the command palette scaffolds a named, working block |
| Legend templating | `{current_progress}`, `{total}`, and `{percent}` placeholders, renamed in Settings if you like |
| Validated settings | Colors, durations, font sizes, and totals are checked before saving; invalid values are restored visibly, never persisted silently |
| Loud errors, quiet success | Unknown or invalid options render an inline warning naming the problem instead of a dead bar |
| Three animations | `instant`, `smooth`, or `wave` texture — all disabled under reduced-motion preferences |
| Derived bars | `source: time` (day/week/month/year/custom), `source: tasks` (checkbox count in the note), `source: property` (frontmatter value), `source: rollup` (numeric property summed across notes carrying a tag), or `source: table` (done/total cells of a markdown table row) — read-only projections |
| History, streaks, backfill | Up to 366 recorded days per bar; heatmap/chart views, `{streak}` with grace days, gear modal backfills any day (including paused days) |
| Pace tracking | `startDate`/`deadline` window draws an expected-progress marker and `{pace}` legend term |
| Group blocks | ```` ```progress-bars ```` renders several titled bars in one container, optionally sorted |
| Dark-theme pairs | `colorDark` / `backgroundColorDark` overrides follow your Obsidian/system theme |
| Weekly & inverted goals | `cadence: weekly` keys history by Monday; `invert: true` counts down an at-most goal (remaining → percent complete) |
| Cross-note bars | `targetNote:` derives from another note; `writeTo:` mirrors manual changes into its frontmatter |
| Gear adjust + drag | ⚙ button (steppers, exact value, any-date backfill, paused days); drag across the track to scrub; status bar shows today's overall % |
| Sentence logging | Command palette: type `Water +250`, `Water = 500`, or `Water done` |
| Agent surface (MCP) | Dependency-free stdio MCP server (`scripts/mcp-server.mjs`): list/log/export only — no delete tool exists |
| Markdown export | **Export progress history** command writes a streak table for every bar into your vault |
| Zero runtime dependencies | Single `main.js` + `styles.css`, built with esbuild, wave texture embedded |

---

<a id="examples"></a>

## 💧 Examples

The original motivation, still the best one: track today's water directly in a daily note. Each finished glass is one click.

```progress-bar
name: Water
initialProgress: 0
total: 3000
color: #0055ff
increment: 250
legend: Water drunk today {current_progress}ml/{total}ml
```

More fits: reading goals (`total: 300`, `increment: 1`, `{percent}%` in the legend), workout sets, meditation minutes, coding sprints, and project milestones tracked in project notes. Whatever resets daily — or whenever you long-press it — is a good candidate.

---

<a id="screenshots"></a>

## 🖼️ Screenshots

| In a note | Settings |
|---|---|
| ![Progress bars rendered in a note](assets/screenshots/progress-bars.png) | ![Plugin settings tab with inline documentation](assets/screenshots/settings.png) |

---

<a id="installation"></a>

## 📥 Installation

**Prerequisites:** [Obsidian](https://obsidian.md) 1.4.0 or newer.

**Option A — from a release (manual install):**

1. Download `main.js`, `styles.css`, and `manifest.json` from the [latest release](https://github.com/mathe00/obsidian-progress-bar-plugin/releases).
2. Create the folder `<your-vault>/.obsidian/plugins/interactive-progress-bar-plugin/` in your vault.
3. Place the three files in that folder.
4. Restart Obsidian, then enable **Interactive Progress Bar Plugin** under **Settings → Community plugins**.

**Option B — build from source:**

```bash
git clone https://github.com/mathe00/obsidian-progress-bar-plugin.git
cd obsidian-progress-bar-plugin
bun install
bun run build
```

Then copy `main.js`, `styles.css`, and `manifest.json` into the folder from step 2 above and enable the plugin.

Plugin ID: `interactive-progress-bar-plugin` · desktop and mobile (`isDesktopOnly: false`).

---

<a id="quick-start"></a>

## ⚡ Quick Start

1. Open the command palette (`Ctrl/Cmd+P`) and run **Insert progress bar** — a named block appears at your cursor.
2. Switch to Reading view and **click the bar**: the fill and legend advance by `increment`, and the value is saved for today.
3. Made a mistake? **Right-click, long-press, or press Home** to reset — then hit **Undo** in the toast if it was an accident.

Prefer typing? Paste this and adjust:

```progress-bar
name: Water
total: 3000
increment: 250
legend: {current_progress}/{total}ml ({percent}%)
```

---

<a id="usage"></a>

## 🧭 Usage

### Bar options

Every key is optional except when noted; missing values fall back to Settings defaults. Unknown keys and invalid values are reported inline under the bar (`Progress bar: unknown option "totla"; invalid total "0"`), never silently ignored.

| Option | Default | Meaning |
|---|---|---|
| `name` | *(semantic fallback, see below)* | Alphabetic/digit identifier scoping persistence to this bar in this note. **Strongly recommended.** |
| `initialProgress` | `0` | Value shown when nothing was saved today |
| `total` | Settings `total` | Value representing 100 % (must be > 0) |
| `increment` | `10` | Amount added per click / arrow step (must be > 0) |
| `color` | Settings bar color | Fill color (hex, named, or functional CSS color) |
| `backgroundColor` | Settings track color | Track color behind the fill |
| `width` | `100%` | CSS width of the widget |
| `height` | `30px` | CSS height of the track |
| `legend` | *(empty)* | Text under the bar; supports `{current_progress}`, `{total}`, `{percent}` (terms renamable in Settings) |
| `animation` | Settings animation | `instant`, `smooth`, or `wave` |
| `transitionDuration` | Settings duration | CSS duration, e.g. `0.5s` |
| `legendFontSize` | Settings font size | CSS font size, e.g. `0.8em` |
| `source` | `manual` | `manual`, `time`, `tasks`, `property`, `rollup`, or `table` — where the value comes from |
| `timeRange` | `day` | For `source: time`: `day`, `week`, `month`, `year`, or `custom` with `start`/`end` |
| `property` | *(required for property/rollup)* | Frontmatter key read by `source: property`, summed across tagged notes by `source: rollup` |
| `tagFilter` | *(none)* | Tag (with or without `#`) whose notes `source: rollup` sums |
| `tableRowKey` | *(none)* | First-column row label read by `source: table` (`done`/`total` header columns) |
| `statusTo` / `statusRules` | *(none)* | Frontmatter key receiving the threshold label on manual changes; rules like `100:Finished,50:Reading` (0–100 thresholds) |
| `taskFilter` | *(all tasks)* | Substring filter for `source: tasks` lines (case-insensitive) |
| `startDate` / `deadline` | *(empty)* | Pace window (`YYYY-MM-DD`); enables the marker and `{pace}` |
| `graceDays` | Settings grace | Missed days tolerated inside a `{streak}` |
| `historyView` | Settings view | `none`, `heatmap`, or `chart` under the bar |
| `colorDark` / `backgroundColorDark` | *(same as light)* | Dark-theme color overrides |
| `cadence` | `daily` | `weekly` keys persistence/history by Monday instead of day |
| `invert` | `false` | At-most goal: percent counts completion down from `total` |
| `targetNote` | *(this note)* | Note that `source: tasks/property` reads from (cross-note) |
| `writeTo` | *(none)* | Frontmatter key in the target note updated on every manual change |
| `doneChars` | `xX` | Checkbox characters counting as done for `source: tasks` |
| `valueMap` | *(none)* | Value mapping for property bars, e.g. `valueMap: low=1,ok=2,great=3` |
| `minimum` | `false` | Minimum-set member: `{perfect}` counts only minimum bars when any exist |
| `from` / `to` | *(unbounded)* | Life range (`YYYY-MM-DD`): days outside neither render nor count |
| `periods` | *(none)* | Handover markers `2026-01-01:Book A,2026-06-01:Book B` + `{period}` term |

### Gestures and accessibility

| Input | Effect |
|---|---|
| Click / tap the bar | `+increment`, clamped at `total` (a full bar never wraps to 0) |
| Right-click, long-press (600 ms), or `Home` when focused | Reset to 0, with an **Undo** toast (15 s, button labelled per bar) |
| `ArrowRight` / `ArrowUp` · `ArrowLeft` / `ArrowDown` | `±increment` |
| `Enter` / `Space` when focused | `+increment` |
| `End` when focused | Jump to `total` |
| Drag across the track | Scrub the value by position (manual bars; the trailing click is eaten) |
| ⚙ gear button on the bar | Adjust modal: ±step buttons, exact value, any-date backfill, paused days, reset |
| Click a history day (heatmap/chart) | History cells are display-only — use the gear modal to backfill a date |

The bar is a focusable slider: `Tab` reaches it, focus is visible, `aria-valuenow/min/max/valuetext` stay in sync, the accessible name is the rendered legend, and legend changes are announced (`aria-live`). All animation is dropped when your system requests reduced motion. Reset gestures honour the **Enable Reset on Right Click** setting (right-click, long-press, and Home together).

<a id="daily-persistence"></a>

### Daily persistence

Values persist in `progressBarMemory.json` inside the plugin folder, keyed `<notePath>-<barName>` with the **local** calendar date. Yesterday's entry is ignored on a new day (the bar restarts at `initialProgress`) while its history is kept (up to 366 days per bar; legacy entries without history are pruned at startup only when stale). Persistence goes through Obsidian's vault adapter only — no raw filesystem access — so it works identically on mobile.

> **Naming matters.** `name: Water` is the durable identity of a bar. Without it, the plugin derives a stable fallback key from `legend|total|increment`: recoloring or reformatting such a block keeps its progress, but editing its legend, total, or increment starts a fresh entry (and two identical unnamed blocks share one). Add a `name`.

### Settings

Defaults for every option above live in **Settings → Interactive Progress Bar Plugin**, which also embeds the full option documentation with copyable examples. Legend terms (`{current_progress}` / `{total}`) can be renamed there — existing notes keep using the names they were written with, so rename with care. Free-text fields (colors, durations, font sizes, totals) are validated before saving: an invalid value restores the previous valid one on blur and marks the field, instead of persisting something silently broken. Settings save immediately to `data.json`.

---

### Derived bars (time, tasks, property, rollup, table)

Set `source` to project a value instead of storing one. Derived bars are read-only (`aria-readonly`, clicks explain themselves in the tooltip) and snapshot today's derived value into history on every render, so streaks stay truthful.

```progress-bar
name: DayProgress
source: time
timeRange: week
total: 100
legend: Week {current_progress}% · {percent}%
```

```progress-bar
name: ShipTasks
source: tasks
taskFilter: Ship
legend: Tasks {current_progress}/{total}
```

```progress-bar
name: Mood
source: property
property: energy
total: 10
legend: Energy {current_progress}/{total}
```

### History, streaks, and backfill

Every value change is recorded per local day (bar clicks, keyboard steps, resets, derived snapshots). Today's value is the live one; past days stay in the record. `historyView: heatmap` draws twelve weeks of day cells, `chart` draws the last fourteen days as bars — both are display-only views (summarised as one labelled image for assistive tech); backfill any day from the **gear modal**. The legend terms `{streak}` (consecutive active days ending today or yesterday, tolerating `graceDays` misses) and `{percent}` work in any legend.

### Pace

With `startDate` and `deadline`, a marker on the track shows where progress should be today, and `{pace}` renders as `ahead by N%`, `behind by N%`, or `on pace`. Related legend terms: `{perDay}` (amount still needed per day to finish by the deadline), `{eta}` (projected completion date from your recent daily gain rate), `{trend7}` / `{trend30}` (momentum vs the previous window, in percentage points), and `{perfect}` (`perfect day` when every bar in the note is at 100 % — or only the `minimum: true` bars, when any exist, so a small core set defines your minimum day):

```progress-bar
name: Thesis
total: 300
startDate: 2026-01-01
deadline: 2026-06-30
legend: "{current_progress}/{total} pages · {pace}"
```

### Group blocks

One container, several bars, optional sort by initial percent:

````progress-bars
title: Sprint 12
sort: desc
---
name: Frontend
total: 20
initialProgress: 15
legend: Frontend {current_progress}/{total}
---
name: Docs
total: 10
initialProgress: 2
legend: Docs {current_progress}/{total}
````

### Weekly, inverted, and cross-note bars

`cadence: weekly` accumulates one value per week (keyed by Monday): clicks add into the current week, `{streak}` counts consecutive active weeks. `invert: true` flips an at-most goal (e.g. cigarettes left): the fill and `{percent}` show completion, clicks count the value down, and reset returns to `total`. `targetNote: Other.md` points a tasks/property bar at another note, and `writeTo: energy` mirrors every manual change into that note's frontmatter (`energy: 5`) — creating the target note from your default template first when it does not exist yet (Obsidian 1.16+) — so a dashboard note can track a habits note, or a habits note can publish into a dashboard.

### Sentence logging and agents

The **Log progress by sentence** command takes one line — `Water +250`, `Water = 500`, `Water done` — resolves the bar by name, and records through the same bounded path as clicks (ambiguous names are refused, never guessed). Shortcuts, Tasker, and webhooks can use the same path without opening Obsidian: `obsidian://progress-bar?bar=Water&amount=250` (or `value=` / `done=true`). The same surface exists for external agents as a dependency-free MCP server:

```bash
PB_PLUGIN_DIR=/path/to/<vault>/.obsidian/plugins/interactive-progress-bar-plugin bun run mcp
```

Tools: `list_bars`, `log_progress` (add/set/done for today), `export_history`. There is deliberately **no delete tool**: an agent connected here can log values but can never erase a bar or its history. The server is a local stdio process you start yourself — no network listener, no OAuth surface to protect. Set `PB_MCP_TOKEN` on the server to require callers to pass the same `_token`; on an unreadable memory file the server refuses reads and writes instead of reporting an empty vault. Concurrent Obsidian+MCP writes in the same milliseconds can still race — the plugin re-reads inside its write queue and MCP verifies after writing, so sequential use is safe.

### Export

**Export progress history (Markdown)** (command palette) writes `Progress History Export.md`, `Progress History Export.html` (self-contained, print-ready), and `Progress History Export.pdf` (generated directly, no external tools) at your vault root: every bar with today's value, its streak, the last seven days, a perfect-day verdict, and a year summary (active days, best day, best streak per bar). It also refreshes `progress-widget.json` at the vault root (today's values + streaks + generation date) for home-screen widgets and scripts to consume. Re-running export overwrites these files. Read-only — like every command in this plugin, nothing deletes bars or history; writes are limited to inserting bars and recording values.

### Recipes: Bases and Dataview

No Dataview required — but if you keep a Bases table of projects, a guarded numeric percent keeps column averages honest (an unguarded `done/total` at `total = 0` yields NaN and poisons the Average):

```text
if(total > 0, min(done / total * 100, 100).round(), null)
```

Pair it with a text bar formula for display and keep the numeric one for sorting/filtering. Dataview users can read the same frontmatter properties this plugin writes via `writeTo`.

Prefer a real bar widget? This plugin registers a custom Bases view, **Progress Bars**: point its *Done property* and *Total property* options at your numeric properties and every row renders a labelled bar (percentages are clamped, `total = 0` renders empty instead of NaN). Create a `.base` file, switch the view type to **Progress Bars**, and pick the two properties.

<a id="architecture"></a>

## 🏗️ Architecture

Pure logic (`src/types.ts`, `src/utils.ts`) stays free of Obsidian/DOM imports and is unit-tested without mocks; rendering, persistence, and settings sit behind thin adapters.

```text
src/
├── main.ts          # Entry: settings load, code-block processor, insert command
├── types.ts         # Domain types, defaults, settings normalization
├── utils.ts         # Pure helpers: source parser, legend templating, clamping
├── memory.ts        # progressBarMemory.json via the vault adapter
├── progress-bar.ts  # Slider rendering + pointer/keyboard/touch interactions
├── settings.ts      # Settings tab with validated inputs + inline docs
├── insert-modal.ts  # Guided insert form (preview + bounded write)
├── sentence-modal.ts # One-sentence log input
scripts/mcp-server.mjs # Bounded stdio MCP server (list/log/export, no delete)
├── styles/wave.css  # Wave keyframes, focus ring, warning style
└── testing/         # Obsidian runtime stub for Vitest
```

Generated files (`main.js`, `styles.css`) are build outputs — edit `src/**` and rebuild.

---

<a id="compatibility"></a>

## 🔧 Compatibility

| | |
|---|---|
| Obsidian | ≥ 1.4.0 (`minAppVersion` in `manifest.json`) |
| Platforms | Desktop and mobile (vault-adapter persistence, no `fs`) |
| Themes | Any — bars use your per-bar/Settings colors; pick contrast you can read |

---

<a id="known-limitations"></a>

## ⚠️ Known Limitations

- **Derived bars are read-only projections.** `source: time/tasks/property/rollup/table` bars compute their value live and ignore clicks and resets; edit the source (note checkboxes, frontmatter, the tagged notes, the table, or the date) to change them. Manual bars are the writable ones. Backfilling past days still works on derived bars; today does not (it would be overwritten by the next live computation, so the gear modal refuses it with an explanation).
- **The MCP server is a local stdio process you launch yourself** against a vault path you pass it. There is no network listener and no account/OAuth layer — trust is the local machine boundary, and its tools cannot delete anything. Don't run it concurrently with clicking bars in Obsidian: both writers re-read before writing, but simultaneous cross-process writes can still race in the milliseconds between read and write.
- **Status-bar daily score is desktop-only** (Obsidian has no mobile status bar). On mobile, pin **Log progress by sentence** or **Insert progress bar** to the navigation bar / editor toolbar instead (Settings → Interface).
- **Unnamed bars** re-key when their legend/total/increment changes (see [Daily persistence](#daily-persistence)). Name your bars.
- **Legacy parser splits on commas**, so functional colors like `rgb(1, 2, 3)` cannot be written inside a block — use hex or named colors there.
- **Custom colors are your responsibility**: Settings validate CSS syntax, not contrast against your theme.

---

## 🤝 Contributing

Bun is the toolchain. The usual loop:

```bash
bun install
bun run dev   # watch: rebuild main.js + styles.css on change
bun run check # typecheck + lint + format check + tests + build — must exit 0
```

Targeted checks while iterating: `bun run typecheck`, `bun run lint`, `bun run test`, `bun run build`. The codebase is strict TypeScript (`strictTypeChecked` ESLint, Prettier, exact optional properties): fix the code, don't weaken the flags. Issues and pull requests are welcome — and if you just want to say the water tracker works, that is welcome too.

---

<a id="acknowledgments"></a>

## 🙏 Acknowledgments

- The original single-file plugin by [mathe00](https://github.com/mathe00/obsidian-progress-bar-plugin) and its contributors, whose idea — click a bar in your note to log a glass of water — this rewrite keeps intact.
- The Obsidian team for the plugin API, the vault adapter model, and `registerDomEvent` done right.

---

<a id="license"></a>

## 📄 License

MIT — see [LICENSE](LICENSE). Use it in your vault, fork it, ship it; attribution appreciated, not required.

---

Made with ❤️ and ☕ — happy tracking!

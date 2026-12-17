# Zotero Literature Timer

[简体中文](README.md) · [Usage Guide (ZH)](docs/USAGE.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md)

A lightweight, offline-first **Zotero 7 / 8 / 9 / 10** extension (no Actions & Tags dependency) that measures **real active reading time** on PDFs and study-card notes, displays a **PDF indicator dot + progress bar + compact duration** in your item list, and automatically stamps today's date into Zotero's `Archive Location` (`archiveLocation` / 「档案编号」) once you study an item for 20 minutes.

![Zotero Literature Timer workflow overview](docs/assets/workflow-overview.svg)

## Features

- **Genuine Reading Detection (Windows Anti-Idle)**: Samples every 250 ms via Win32 desktop visibility and occlusion checks (`user32.dll` / `dwmapi.dll`). Timing pauses immediately when the Zotero reading area is covered by another window, unfocused/minimized, pointer leaves the reading region, or system idle reaches 5 minutes.
- **Dual Study Targets**: Separately tracks active reading in the Zotero PDF Reader (`pdfMs`) and active editing/reading in child or standalone notes whose title starts with `文献卡片` (`cardMs`), showing a live `HH:MM:SS` readout on the tab bar.
- **Compact `研读用时` Column + Green PDF Indicator Dot**:
  - Displays a crisp green dot (`#22c55e`) on rows that have at least one non-deleted PDF attachment—even before any reading time is logged—and updates automatically when attachments are added or removed, allowing you to hide the built-in paperclip attachment column;
  - Visual progress bar fills at **30 minutes** while keeping exact cumulative duration without any cap;
  - Omits leading `0h` under one hour (`0m`, `5m`, `57m`, and `1h32m` for >= 1 h), with full `HH:MM:SS` on hover.
- **20-Minute Auto-Stamp to `Archive Location`**: Once cumulative reading time reaches 20 minutes and the item's `archiveLocation` field is empty, writes today's local date as `YY-M-D` (e.g. `26-12-17`). Existing values are **never overwritten**.
- **Customizable & Atomic Local Storage**: Customize bar fill/track colors and toggle auto-archiving or PDF dots in `Settings → 研读用时`. Totals are atomically saved every 30 seconds (`.tmp` + `.bak`) to `<Zotero Data Directory>/literature-timer/totals.json` with zero network requests.

## Screenshots

### Item Tree Column (`研读用时` with PDF Dot, Bar & Auto-Stamped `档案编号`)

![Item list column overview](docs/assets/list-column-overview.png)

### Live Reader Readout on Tab Bar

![Live reader timer readout](docs/assets/reader-live-timer.png)

### Preference Pane (`设置 → 研读用时`)

![Preference pane](docs/assets/settings-pane.png)

## Installation

**Compatibility**: Zotero `7.0` – `10.*`

1. Download the latest `zotero-literature-timer-1.0.0.xpi` from [Releases](https://github.com/GuoZhongyuan-CUFE/zotero-literature-timer/releases).
2. Open Zotero and go to **Tools → Add-ons**.
3. Drag and drop the `.xpi` file into the Add-ons Manager (or click the gear icon → **Install Add-on From File…**).
4. Right-click the item list header to enable the **研读用时** column.

## Build & Verify Locally

Requires Node.js >= 22 and Python >= 3.10:

```sh
npm run check
npm test
npm run build
```

This generates reproducible release artifacts in `dist/` (`zotero-literature-timer-1.0.0.xpi`, `update.json`, `SHA256SUMS.txt`).

## License

Released under the [MIT License](LICENSE).

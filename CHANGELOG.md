# Changelog

## v1.0.0

First standalone release extracted and enhanced from the local `Actions & Tags` reading-timer script.

### Highlights
- Packaged as a standalone Zotero bootstrap extension (`literature-timer@guozhongyuan-cufe.github.io`) compatible with **Zotero 7 / 8 / 9 / 10** (`7.0` – `10.*`), with zero dependency on Actions & Tags.
- Genuine active reading tracker for both Zotero PDF Reader (`pdfMs`) and `文献卡片` study notes (`cardMs`), using Windows Win32 visibility & window-occlusion checks and a 5-minute idle threshold.
- Compact **研读用时** item-tree column:
  - Omits leading `0h` under 1 hour (`0m`, `5m`, `57m`, and `1h32m` for >= 1 h);
  - Displays a green PDF indicator dot (`#22c55e`) on rows containing non-deleted PDF attachments (even before timing begins), refreshing automatically via `Zotero.Notifier` when attachments change;
  - Customizable progress fill & track colors and feature toggles in `Preferences → 研读用时` (`preferences.xhtml`).
- Automatically stamps today's local date (`YY-M-D`) into `archiveLocation`（「档案编号」）once cumulative reading time reaches 20 minutes and the field is still empty (existing values are never overwritten).
- Atomic `.tmp` + `.bak` storage in `<Zotero Data Directory>/literature-timer/totals.json`, plus optional legacy JSON migration via `extensions.zotero.literatureTimer.legacyDataPath`.

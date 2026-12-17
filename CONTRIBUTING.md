# Contributing

Thank you for your interest in improving **Zotero Literature Timer**.

## Reporting Issues

When filing an issue, please include:
- Operating system and Zotero version (e.g., Windows 11, Zotero 10.0.10 / Zotero 7.0.x);
- Plugin version;
- Steps to reproduce and any relevant error output from `Help → Debug Output Logging`.

Please avoid sharing private library backups, personal filesystem paths, or copyrighted PDFs.

## Local Checks & Packaging

Requires Node.js >= 22 and Python >= 3.10. Before opening a pull request, run:

```sh
npm run check
npm test
npm run build
```

## Design Principles

- **Zero network requests**: Do not add telemetry, remote checks, or external uploads.
- **Non-destructive writes**: Preserve user metadata—never overwrite a non-empty `archiveLocation`（「档案编号」）, and always keep `totals.json` writes atomic (`.tmp` + `.bak`).
- **Zotero 7–10 compatibility**: Keep `ItemTreeManager`, `PreferencePanes` (`preferences.xhtml`), and XPCOM/ESM imports working across Zotero 7, 8, 9, and 10.

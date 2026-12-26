# dsh-pod-ui

Single-entry Glow frosted-glass workbench UI for DeepSeek Harness (`dsh`): main Pod session + sidebar modules, Xingling live task companion, single-line composer, Pod glyph status light, and Worker bubbles.

## 3.0.2 Highlights

![Xingling live companion above the conversation in light Glow theme](./assets/screenshots/xingling-main-light.png)

![Xingling live companion in dark Glow theme](./assets/screenshots/xingling-main-dark.png)

- **Xingling Live Companion**: choose from 6 idle activities (auto, work, refine, learn, eat, music, sleep); active tasks always take priority and show live progress in the frosted-glass status bubble without exposing chain-of-thought or raw tool payloads.
- **Clean Layout & Fixed Footer**: unified top header across main and module sessions (no duplicate title row), elevated Xingling placement, and fixed 64px bottom-left account footer with zero jump on load.
- **Adaptive & Silent**: supports light/dark Glow & Classic themes, mobile/narrow viewports, and `prefers-reduced-motion`; completely silent with clean unmount/hot-reload lifecycle cleanup.

## Install

```bash
# Install from npm (once published)
dsh plugin --profile <profile> add dsh-pod-ui

# Or install directly from GitHub subdirectory
dsh plugin --profile <profile> add "github:doublesking/dsh-pods-debug#main&path:/dsh-pod-ui"

# Or install from a local checkout
dsh plugin --profile <profile> add file:/path/to/dsh-pods-debug/dsh-pod-ui
```

Out of the box (zero config), sessions are created under `$HOME/work` with five built-in modules (`Inbox`, `Todo`, `Ops`, `Surf`, `Radar`), and optional external boards disabled.

## Configuration

Optional settings live under the `dsh-pod-ui` entry in your profile's `cordis.patch.yml`:

| Key | Default | Description |
| --- | --- | --- |
| `workDir` | `$HOME/work` | Absolute base directory for the main session and modules without a dedicated directory |
| `modules` | 5 built-in modules | Array of module names (`"Todo"`, optional `"NAS"` / `"Cinema"`) or `{ name, desc?, dir? }` objects (max 6 chars per name, up to 12 modules) |
| `externalBoards` | `false` | Enable optional external task boards (`true` or `{ gemini, muse }`) |

The host side serves resolved config on `GET /api/dsh-pod-ui/config` and creates configured directories on demand via `POST /api/dsh-pod-ui/ensure-dir`.

## Build & Test

```bash
npm run build   # bundles lib/client.js with inline WebP assets and config
npm run check
npm test
```

## Uninstall

```bash
dsh plugin --profile <profile> remove dsh-pod-ui
```

Restores the official DeepSeek Harness UI cleanly. See [CHANGELOG.md](./CHANGELOG.md) for full release notes.

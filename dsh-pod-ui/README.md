# dsh-pod-ui

Single-entry Glow frosted-glass workbench UI for [DeepSeek Harness (dsh)](https://github.com/deepseek-ai): main Pod session + five built-in sidebar modules, Xingling live task companion, automatic file-based memory & reply-style bootstrap, and guided first-run onboarding.

## 3.2.0: Memory Evolution Workbench, Zero-LLM Sentinel, Stateless Presets & External IM Bridge

![Xingling live companion in light Glow theme](./assets/screenshots/xingling-main-light.png)

![Dark Glow theme](./assets/screenshots/xingling-main-dark.png)

- **Memory Evolution Workbench & Secret Redaction**: `memory/*.md` upgrades into a live editor with a `INDEX.md` load-budget gauge (200 lines / 24 KB, 80% warning & one-click archive to `memory/archive.md`), `0600` atomic writes, automatic secret redaction before disk write, optimistic concurrency conflict guard, and Git commit history / colorized diff / one-click rollback (`memory/.git`).
- **Zero-LLM Read-Only Health Scanner (`Sentinel`)**: scans memory secret leaks (never echoing raw values), budget overflow, clustered errors in recent daily ledgers, stalled `pod-ops` requests, and `pod-verify` reports — available in the **Pod Console** and as a standalone CLI (`node lib/sentinel-cli.js`).
- **Stateless Portable Preset Packs**: export/import single-file Markdown (`dsh-pod-preset/v1`) rule bundles with automatic secret & path sanitization (zero personal memory or credentials; all imported routines forced `paused: true`), plus 3 bundled starter packs (`personal-assistant`, `tech-radar`, `ops-guardian`).
- **External IM Bridge**: connect Feishu/Lark (with HMAC-SHA256 signing), WeCom, DingTalk, Slack, Discord, or custom HTTPS webhooks (`0600` isolated config, public HTTPS SSRF guard, outbound secret redaction) and push Sentinel digests in one click.
- **Out-of-the-box setup & Xingling companion**: automatic idempotent bootstrap of `~/.dsh/AGENTS.md`, `~/work/memory/*`, and 5 built-in modules (`Inbox`, `Todo`, `Ops`, `Surf`, `Radar`), plus guided onboarding and 6 live Xingling poses.

See [CHANGELOG.md](./CHANGELOG.md) for full release notes.

## Prerequisite / Companion Plugins

`dsh-pod-ui` works standalone for the main Pod session, memory system, reply style, and `Todo / Ops / Surf / Radar`. For full mail management and public HTTPS password protection, install these two companion plugins:

| Plugin | Purpose | Install Command |
| --- | --- | --- |
| **`dsh-email`** | Mail plugin (**required for Inbox module**) | `dsh plugin --profile <profile> add dsh-email` |
| **`dsh-auth-gate`** | Password login gate (**recommended for public URLs**) | `dsh plugin --profile <profile> add dsh-auth-gate@0.23.1` |

> Tip: Using `deploy/dsh-auth-gate/` from the full repository applies the Glow localized login UI and in-process host-cookie patch (clean domain login with no `?token=` redirect). Or run a single full-stack command:
> `bash deploy/install.sh --full`

## Installation

```bash
# Option 1: Install from DSH Plugin Market / npm (auto-bootstraps memory & reply style on startup)
dsh plugin --profile <profile> add dsh-pod-ui
# Add companion prerequisite plugins:
dsh plugin --profile <profile> add dsh-email
dsh plugin --profile <profile> add dsh-auth-gate@0.23.1

# Option 2: 1-click full install from repo (UI + memory + reply style + dsh-email + patched dsh-auth-gate)
git clone https://github.com/doublesking/dsh-pods-ui.git
cd dsh-pods-ui && bash deploy/install.sh --full
```

## Configuration (All Optional)

Under the `dsh-pod-ui` entry in your profile's `cordis.patch.yml`:

| Key | Default | Description |
| --- | --- | --- |
| `workDir` | `$HOME/work` | Absolute root directory for the main Pod session, memory, and modules |
| `modules` | Five built-in modules | Array of built-in names (`"Inbox"`, `"Todo"`, `"Ops"`, `"Surf"`, `"Radar"`, optional `"NAS"` / `"Cinema"`) or `{ name, desc?, dir? }` objects |
| `externalBoards` | `false` | `true` or `{ gemini, muse }` to enable external helper status boards |
| `autoSeed` | `true` | Automatically seed missing memory, ledger, reply-style, and module template files on startup (`false` to disable) |

## Uninstall

```bash
dsh plugin --profile <profile> remove dsh-pod-ui
```

Restores the stock dsh UI while keeping all your memory and ledger files under `~/work/`.

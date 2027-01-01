# dsh-pod-ui

Single-entry Glow frosted-glass workbench UI for [DeepSeek Harness (dsh)](https://github.com/deepseek-ai): main Pod session + five built-in sidebar modules, Xingling live task companion, automatic file-based memory & reply-style bootstrap, and guided first-run onboarding.

## 3.4.0: Fused Live Browser Split-Pane, Main-Module Bus & Multi-Device Polish

![Xingling live companion in light Glow theme](./assets/screenshots/xingling-main-light.png)

![Dark Glow theme](./assets/screenshots/xingling-main-dark.png)

- **Fused Live Browser Split-Pane (Pure Takeover + Full Dashboard)**: open a live browser directly beside your Pod conversation—draggable right split-pane on desktop, top-browser / bottom-chat stacked split-pane on tablets & mobile (`< 900px`) with 1-click fullscreen toggle and native single-finger touch scrolling. Automatically syncs Chrome viewport size to the pane, with desktop IME proxy + mobile Chinese text bar (`inserttext`) for seamless logins, QR codes, and browsing via `Surf` + `agent-browser`.
- **Main ↔ Permanent Module Collaboration Bus & Tiered Approval**: dispatch tasks and receive structured receipts across `Inbox / Todo / Ops / Surf / Radar` via native collapsed `turn-trigger` notices (`pod_dispatch_module`, `pod_report_main`, `pod_request_main`, `pod_list_module_tasks`). Enforces main-session-only `sudo` elevation while quote-aware policy auto-approves safe read-only diagnostics, workspace writes, and public browsing (keeping all redline actions under manual confirmation).
- **Pause Control, Subagent Guardrails, Waiting-for-You Inbox & Secret Vault**: 1-click global/per-module pause, stall/loop circuit breakers, cross-module approvals merged into Xingling's status pill, and AES-256-GCM host secret vault (`0600`, `secret_http` + `lib/secret-exec.js`).
- **Memory Evolution Workbench, Zero-LLM Sentinel, Stateless Presets & External IM Bridge**: `INDEX.md` budget gauge + archive, `0600` secret-redacting editor, `memory/.git` diff & rollback, zero-LLM health scanner, portable single-file Markdown preset packs, and Feishu/WeCom/DingTalk/Slack/Discord webhook bridge.
- **Out-of-the-Box Bootstrap & Responsive Polish**: automatic idempotent seeding of `~/.dsh/AGENTS.md`, `~/work/memory/*`, and 5 built-in modules, height-adaptive onboarding cards with pinned action bars (no clipping on high-DPI displays), synced custom companion names, and crisp mobile header controls.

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
| `browserUrl` | `""` | Optional HTTPS URL of your `agent-browser` live dashboard (e.g. `https://surf.example.com`); can also be set from the UI |
| `browserDashboardPort` | `4848` | Optional local `agent-browser dashboard` port used by the host bridge for status discovery and safe navigation/viewport/text input |

## Uninstall

```bash
dsh plugin --profile <profile> remove dsh-pod-ui
```

Restores the stock dsh UI while keeping all your memory and ledger files under `~/work/`.

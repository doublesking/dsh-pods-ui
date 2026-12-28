# dsh-pod-ui

Single-entry Glow frosted-glass workbench UI for [DeepSeek Harness (dsh)](https://github.com/deepseek-ai): main Pod session + five built-in sidebar modules, Xingling live task companion, automatic file-based memory & reply-style bootstrap, and guided first-run onboarding.

## 3.3.0: Pause & Subagent Guardrails, Waiting-for-You Inbox & AES-256-GCM Secret Vault

![Xingling live companion in light Glow theme](./assets/screenshots/xingling-main-light.png)

![Dark Glow theme](./assets/screenshots/xingling-main-dark.png)

- **Global / Per-Module Pause & Subagent Guardrails**: pause any module or the entire Pod in one click (immediately interrupting active subagents via `interruptByParent`, preserving memory & sessions), plus configurable stall/loop circuit breakers, parent-decides-non-redline delegation, untrusted-input demotion, and coalesced wakes (synced to `.pod-runtime-policy.json`).
- **Cross-Module "Waiting for You" Merged into Xingling's Status Pill**: aggregates blocked session approvals (`pendingInteraction`), Muse approval tasks, pending Secret Vault requests, and global pause status directly inside Xingling's existing status pill & dropdown menu with 1-click navigation (no extra sidebar block).
- **Host Secret Vault & Proxy Injection (`secret_http` + `lib/secret-exec.js`)**: store API keys & tokens encrypted at rest (`AES-256-GCM`, `0600` outside `workDir`) via dedicated masked input cards so secrets never enter chat or LLM context; supports version rotation, immediate revocation, public HTTPS + `allowedHosts` pinning, and automatic response/stdout scrubbing.
- **Memory Evolution Workbench, Zero-LLM Sentinel, Stateless Presets & External IM Bridge**: `INDEX.md` budget gauge + archive, `0600` secret-redacting editor, `memory/.git` diff & rollback, zero-LLM health scanner, portable single-file Markdown preset packs (all imported routines forced paused), and Feishu/WeCom/DingTalk/Slack/Discord webhook bridge.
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

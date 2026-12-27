# dsh-pod-ui

Single-entry Glow frosted-glass workbench UI for [DeepSeek Harness (dsh)](https://github.com/deepseek-ai): main Pod session + five built-in sidebar modules, Xingling live task companion, automatic file-based memory & reply-style bootstrap, and guided first-run onboarding.

## 3.1.0: True Out-of-the-Box Setup, Onboarding & Auto Memory/Style Bootstrap

![Xingling live companion in light Glow theme](./assets/screenshots/xingling-main-light.png)

![Dark Glow theme](./assets/screenshots/xingling-main-dark.png)

- **One-click ready out of the box**: on first startup, the host plugin idempotently seeds missing workspace files (never overwriting existing files):
  - Global reply style & rules (`~/.dsh/AGENTS.md`): concise conversational bubble style, answer-first replies, action-announcement before tools, and safety red lines;
  - Two-layer file-based memory (`~/work/memory/INDEX.md`, `user.md`, `decision.md`, `project.md`, `lesson.md`, `reference.md`, `proactive-rules.md`) plus daily ledger & review directories (`~/work/.agent-log/`, `~/work/review/`, `~/work/.trash/`, `~/work/out/`);
  - Guidelines and starter files for all five default modules (`Inbox`, `Todo`, `Ops`, `Surf`, `Radar`).
- **Guided first-run onboarding**: first entry to the main `Pod` session opens Xingling's welcome card with live readiness checks for memory/style and prerequisite plugins, auto-binding `~/work` and starting your first personalized setup turn in one click.
- **Xingling live companion**: auto + 6 idle poses (`work`, `refine`, `learn`, `eat`, `music`, `sleep`), real-time task progress pill, Glow & Classic skins, light/dark liquid-pour transitions, and full mobile (`390px`) responsiveness without audio.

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
git clone https://github.com/doublesking/dsh-pods-debug.git
cd dsh-pods-debug && bash deploy/install.sh --full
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

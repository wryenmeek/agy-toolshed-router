# AGY Model-Effort & Cache-Efficiency Profiles

Reference settings profiles for `agy` (`1.5.27`), grounded in Google's [Gemini Thinking](https://ai.google.dev/gemini-api/docs/thinking) and [Context Caching](https://ai.google.dev/gemini-api/docs/caching) guidance (see [`docs/gemini-model-effort-and-cache-research.md`](../docs/gemini-model-effort-and-cache-research.md)).

> **Why `model` and `effort` are passed as CLI flags (not inside these JSON files):**
> `agy` persists non-default `settings.json` keys sparsely and encodes effort directly in newer model IDs (`gemini-4-*-{low,medium,high,xhigh}`, `claude-*-5-5-{low,medium,high}`). Fixed-budget models (`gemini-pro-orchestrator*`) reject forced `--effort` overrides. Passing `--model` / `--effort` per session (and keeping them constant within a session) prevents accidental mid-session Token-0 cache invalidation.

---

## 1. Interactive Sessions (`agy-interactive.settings.json`)

Use [`agy-interactive.settings.json`](./agy-interactive.settings.json) as your baseline for `~/.gemini/antigravity-cli/settings.json` (preserving your `colorScheme`, `permissions`, and `trustedWorkspaces`), or pass it via `--settings`:

| Workload | Recommended Launch Command | Rationale |
| :--- | :--- | :--- |
| **Quick Q&A / Lookups / Triage** | `agy --model gemini-4-hydrogen-low --settings profiles/agy-interactive.settings.json` | Lowest latency and thinking spend; keeps 1M implicit cache active above 4,096 tokens. |
| **Everyday Coding & Reviews** | `agy --model gemini-4-hydrogen-medium --settings profiles/agy-interactive.settings.json` | Balanced reasoning without `high`/`xhigh` overthinking. |
| **Deep Planning / Complex Refactors** | `agy --model gemini-4-carbon-high --settings profiles/agy-interactive.settings.json` | Deeper reasoning budget for multi-file architecture and hard debugging. |
| **Orchestrator (Fixed Budget)** | `agy --model gemini-pro-orchestrator --settings profiles/agy-interactive.settings.json` | Fixed reasoning budget; omit `--effort` so `agy` does not error on unsupported overrides. |

**Interactive Cache Rules:**
- Do **not** switch `--model` or `/effort` mid-conversation (Token-0 `thinking_config` changes invalidate the entire Gemini implicit cache).
- Keep prompts narrow (`@file` mentions) and use Explore → Plan → Execute to avoid uncached crawl loops.

---

## 2. Headless & Router Sessions (`agy-headless-router.settings.json`)

Use [`agy-headless-router.settings.json`](./agy-headless-router.settings.json) via `--settings` for automated one-shots, CI scripts, and `agy-toolshed-router` (`model-gateway`) passthrough spawns. Because `--settings` is ephemeral, it **never** mutates `~/.gemini/antigravity-cli/settings.json`.

| Workload | Recommended Launch Command | Rationale |
| :--- | :--- | :--- |
| **Extraction / Formatting / Classification** | `agy -p --output-format json --disable-slash-commands --dangerously-skip-permissions --model gemini-4-hydrogen-low --settings profiles/agy-headless-router.settings.json "<prompt>"` | Zero interactive/UI overhead (`historySize: 0`, `disableSlashCommands: true`), minimal thinking spend. |
| **Automated Code Edits / Verification** | `agy -p --output-format stream-json --disable-slash-commands --dangerously-skip-permissions --model gemini-4-carbon-medium --settings profiles/agy-headless-router.settings.json "<prompt>"` | Moderate reasoning with deterministic JSON streaming output. |
| **Router Passthrough (`model-gateway`)** | `cwd: '/tmp'`, `--input-format stream-json --output-format stream-json --disable-slash-commands --dangerously-skip-permissions --settings <path-to-router-settings.json> --model <model>` | Isolates from repo `AGENTS.md`/`GEMINI.md` walk-up and eliminates ~10k–30k tokens of cold-spawn overhead. |

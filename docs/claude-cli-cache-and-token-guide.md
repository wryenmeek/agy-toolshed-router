# Claude Code CLI: Cache, Token Budget & Gateway Reference

A consolidated guide to configuring and operating Claude Code CLI for maximum prompt cache hit rates and token efficiency across local sessions, Sandcastle Docker containers, `model-gateway` (Codex & AGY), and dynamic workflows.

---

## 1. Core Prompt Caching & Token Budget Principles

Claude Code sends the full request prefix on every turn in three ordered layers:

1. **System prompt + tool definitions** (changes when loaded tool definitions change)
2. **Project context** (`CLAUDE.md`, auto memory, unscoped rules — loaded at session start or after `/clear` / `/compact`)
3. **Conversation history** (messages, tool calls, tool results — appended every turn)

Caching uses **exact prefix matching**. Any change to an earlier layer, or to the model, speed (`fastMode`), or effort level (on models without cache-preserving effort), invalidates everything after it.

### Core Settings (`~/.claude/settings.json`, `.claude/settings.json`, or `.claude/settings.local.json`)

| Setting / Env Var | Recommended Value | Why |
| :--- | :--- | :--- |
| `promptCacheTtl` / `CLAUDE_CODE_PROMPT_CACHE_TTL` | `"1h"` (API key / long breaks) or `"5m"` (short bursts) | Claude subscriptions default to `1h` within plan limits; API keys/credits/cloud default to `5m`. Use `1h` only if you idle >5 min between turns (1h cache writes cost more). |
| `subagentPromptCacheTtl` / `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` | `"5m"` | Subagents, forks, workflows, and compaction default to `5m`. Keep `5m` unless resuming long-lived subagents across >5 min gaps. |
| `idleCompaction` | `true` (default) | On `1h` TTL, compacts conversations ≥200K tokens after ~54 min idle so returning doesn't reprocess the raw history uncached. |
| `model` | `"sonnet"` (daily) / `"opus"` or `"fable"` (hard tasks) | Avoid `"opusplan"` if you toggle plan mode often (every toggle switches models and busts the cache). |
| `effortLevel` / `CLAUDE_CODE_EFFORT_LEVEL` | `"medium"` or `"low"` | Thinking tokens bill as output tokens. Lower effort for routine tasks; use `ultrathink` or `/effort high` only when needed. |
| `autoCompactEnabled` | `true` | Automatically summarizes history before hitting context limits. |
| `autoCompactWindow` / `CLAUDE_CODE_AUTO_COMPACT_WINDOW` | `325000`–`400000` (project-local) | Prevents re-sending massive 800K+ contexts on every turn (1M models default near ~400K as of v2.1.334). Prefer project-local `"autoCompactWindow": 325000`; avoid setting `CLAUDE_CODE_AUTO_COMPACT_WINDOW` globally. |
| `CLAUDE_CODE_SUBAGENT_MODEL` | `"haiku"` (direct Anthropic only) | Prevents subagents from inheriting expensive Opus/Fable models. **Do not set with `model-gateway`**—it routes subagents to Anthropic passthrough, bypassing Codex/AGY/Grok gateway models. |
| `MAX_THINKING_TOKENS` | `"8000"` (fixed-budget models only) | Caps thinking on older fixed-budget models. Ignored by adaptive-reasoning models (Opus/Sonnet/Haiku 5.5, Fable), which use `effortLevel`. |
| `DISABLE_AUTOUPDATER` | `"1"` (optional) | Avoids background upgrades changing the system prompt/tools unexpectedly on next launch. |

> [!IMPORTANT]
> Never set `DISABLE_PROMPT_CACHING*` or `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` in normal use—the latter causes mid-conversation system notices to be sent uncached.

---

## 2. Sandcastle Docker Containers

Sandcastle runs Claude Code in **isolated, ephemeral containers** using **non-interactive (`-p`) mode** and authenticates via `.sandcastle/.env` (`CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`).

### What Changes in Sandcastle

* **Host `~/.claude/settings.json` is ignored:** Put settings in the repo's **`.claude/settings.json`** (present in the bind-mounted worktree) or pass them via Sandcastle's `claudeCode()` `env` / `extraArgs` (`--settings '<json>'`).
* **Use `5m` cache TTL (`"promptCacheTtl": "5m"`):** Ephemeral single-`run()` containers are destroyed after finishing; paying higher `1h` write rates wastes money unless the container stays alive across >5-minute pauses between `resume()` / `fork()` calls.
* **Disable Auto Memory (`"autoMemoryEnabled": false`):** Unless `~/.claude` is persisted across container runs, auto memory is discarded when the container exits.
* **Disable Auto-Updater (`"DISABLE_AUTOUPDATER": "1"`):** Bake the CLI version into the Docker image.
* **Add hard spend caps:** Pass `--max-budget-usd <amount>` via `extraArgs` for unattended (`AFK`) `ANTHROPIC_API_KEY` runs.
* **Tighter compaction (`"autoCompactWindow": 350000`):** Keeps long `maxIterations` loops from re-sending bloated histories.
* **Implement → Review pipelines:** Separate `claudeCode("opus")` → `claudeCode("sonnet")` calls in `createSandbox()` do **not** share a cache. Use `fork()` on the same model if you want the second step to read the parent's cached prefix.

---

## 3. `model-gateway` (Codex & AGY Proxy) Settings

Configured via `model-gateway env --write-project` (writes to `.claude/settings.local.json`) — see [README.md](../README.md), [`runtime.js`](../lib/runtime.js), [`pins.js`](../lib/pins.js), [`agy-backend.js`](../lib/agy-backend.js), and [`request-worker.js`](../lib/request-worker.js).

### Required Gateway `env` Block

* `ANTHROPIC_BASE_URL`: `"http://127.0.0.1:18764"` (or `"http://api.anthropic.com"` in RC-compatibility mode). Must not be shadowed by a process-level `ANTHROPIC_BASE_URL`.
* `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY`: `"1"` — surfaces gateway models in `/model`.
* `CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK`: `"1"` — required for Codex (`claude-code-proxy`) WebSocket streaming.
* `ENABLE_TOOL_SEARCH`: `"true"` — keeps tool definitions deferred so [`tool-schema-compat.js`](../lib/tool-schema-compat.js) can apply Codex-only JSON Schema regex compatibility after tool resolution while keeping the prefix stable.
* `CLAUDE_CODE_MAX_OUTPUT_TOKENS`: `"64000"` — avoids artificial output truncation.
* **Model Pins (`ANTHROPIC_DEFAULT_OPUS_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL`, `ANTHROPIC_DEFAULT_FABLE_MODEL`):** Keeps native Anthropic passthrough working cleanly alongside gateway models.

### Backend-Specific Tuning

* **Use `[1m]` picker IDs when `gatewayAdvertisedWindow > 200000`:** In [`lib/runtime.js`](../lib/runtime.js), any gateway model whose `gatewayAdvertisedWindow(id) > 200000` (`CODEX_UNKNOWN_MODEL_WINDOW`) gets `[1m]` appended to its picker ID (e.g., `claude-gpt-5.6-terra[1m]`, `claude-agy-gemini-3.1-pro[1m]`), while ≤200K models (such as `claude-agy-gpt-oss-120b` at 128K) omit `[1m]`. The gateway strips `[1m]` before forwarding.
* **Set `"autoCompactWindow": 325000` (project-local, not global):**
  * **Codex** has a measured 920,012-token limit, and late-session Codex WebSocket compaction turns fail more often ([`commands.js`](../lib/commands.js#L1540-L1545)). Compacting around `292K` avoids this.
  * **AGY Gemini** (`agy-backend.js`) translates to Gemini `generateContent` / `agy` CLI without Anthropic `cache_control` breakpoints, so compacting early directly saves input tokens.
* **Effort mapping (`effortLevel`):**
  * **AGY Gemini API** ([`lib/agy-backend.js`](../lib/agy-backend.js)) maps `effort === 'high' ? 8192 : effort === 'medium' ? 4096 : 1024`, so `xhigh`/`max` silently downgrade to `1024` (`low`).
  * **AGY CLI** ([`lib/request-worker.js`](../lib/request-worker.js)) forwards `--effort` when set, and only defaults `gemini-3.1`, `gemini-3.6`, `gemini-3.7`, and `gemini-3.8` to `--effort low` when unset.
  * **Grok & Codex:** [`lib/grok-backend.js`](../lib/grok-backend.js) forwards `request.reasoning = { effort }` for reasoning-capable Grok models, and Codex forwards `output_config.effort` to the upstream Codex session.
* **Avoid global / legacy overrides:** Do **not** set `CLAUDE_CODE_AUTO_COMPACT_WINDOW` globally (or legacy `CLAUDE_CODE_AUTO_COMPACT_WINDOW: "950000"` / `CLAUDE_CODE_MAX_CONTEXT_TOKENS: "920000"`), and do **not** set `CLAUDE_CODE_SUBAGENT_MODEL: "haiku"` (which routes subagents to Anthropic passthrough, bypassing Codex/AGY/Grok gateway models).
* **Restart required:** Fully restart Claude Code after editing `settings.local.json` or updating `gateway-models.json` (`/reload-plugins` does not reload `/model` or `env`).

---

## 4. Workflows, Code Mode & Session Habits

### Dynamic Workflows & Code Mode (Keep Noise in JS Variables)

* **Dynamic Workflows** (`enableWorkflows: true`): Claude writes a JS script (`agent()`, `pipeline()`, `parallel()`) in an isolated runtime. **Intermediate results stay in JS variables**, returning only the final summary to your main context.
  * **Use selectively (`ultracode:` per prompt)** for large fan-outs (audits, 100+ file migrations, multi-source research, iterative fix loops). Note that `ultracode` is an interactive `/effort` keyword (not a `claude --effort` CLI flag); avoid `/effort ultracode` session-wide on small tasks (each `agent()` call has its own system-prompt overhead).
  * **Fan-out cache sharing:** Sibling `agent()` calls with identical model, effort, agent type, tools, schema, and working directory share a cache; Claude Code staggers launches by up to `CLAUDE_CODE_WORKFLOW_PREFIX_STAGGER_MS` (`5000` ms) so siblings hit the first agent's warmed cache (`5m` TTL).
  * **Save & reuse:** Press `s` in `/workflows` to save scripts to `.claude/workflows/<name>.js` and pass parameters via `args`.
* **Code Mode** (`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`): Lets Claude write JS to chain/filter tool calls in one step and return only the needed slice. **User-settings / direct-Anthropic only:** `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` is ignored in project settings, cannot be used through `model-gateway` (Codex/AGY), and does not run in `-p` / Sandcastle headless sessions.

### Daily Session Habits

* **Keep `CLAUDE.md` <200 lines**; move specialized workflows into **Skills** (loaded on demand without busting the prefix) and noisy filtering into **Hooks**.
* **`/clear`** between unrelated tasks ($0 cost; `/rename` first if you need to `/resume`).
* **`/rewind`** instead of `/compact` when abandoning a dead end (truncates back to an **already-cached prefix**).
* **Manual `/compact <focus>`** at natural breaks while the cache is warm.
* **`/recap`** when returning to a session (appends summary without rewriting history).
* **Monitor:** Run `/usage` (check `Prompt cache (main)` hit ratio, miss causes, and press `f` to auto-apply recommendations) and inspect `~/.claude/model-gateway/logs/request-routes.jsonl`.

---

## 5. Ready-to-Use Templates

### A. Local `model-gateway` Project (`.claude/settings.local.json`)

Do **not** paste a manual `env` block or hardcode model pins. Run the gateway CLI so [`lib/pins.js`](../lib/pins.js) probes your installed Claude CLI (for example `claude-opus-5-5[1m]`, `claude-sonnet-5-5[1m]`, and `claude-fable-5[1m]` on CLI `2.1.332`), registers the project in `wired-projects.json`, removes `LEGACY_ENV_BLOCK` keys, and syncs RC-compatibility URLs:

```bash
node "${CLAUDE_PLUGIN_ROOT}/bin/model-gateway.js" env --write-project
# or: node "${CLAUDE_PLUGIN_ROOT}/bin/model-gateway.js" setup --scope project
```

Then add these non-gateway keys alongside the gateway-managed `"env"` block in `.claude/settings.local.json`:

```json
{
  "effortLevel": "medium",
  "autoCompactEnabled": true,
  "autoCompactWindow": 325000,
  "subagentPromptCacheTtl": "5m",
  "idleCompaction": true,
  "env": {
    "_comment": "Populated and maintained by `model-gateway env --write-project` — do not hardcode pins or CLAUDE_CODE_SUBAGENT_MODEL here"
  }
}
```

> [!NOTE]
> Omit `"promptCacheTtl": "1h"` and `"CLAUDE_CODE_SUBAGENT_MODEL": "haiku"` from `model-gateway` projects: `promptCacheTtl` is ignored by Codex/AGY/Grok and forces `1h` write pricing on API-key/overage fallback, while `CLAUDE_CODE_SUBAGENT_MODEL: "haiku"` routes subagents to Anthropic passthrough instead of gateway models.

### B. Sandcastle Docker Container (`.claude/settings.json`)

```json
{
  "model": "sonnet",
  "effortLevel": "medium",
  "promptCacheTtl": "5m",
  "subagentPromptCacheTtl": "5m",
  "autoCompactEnabled": true,
  "autoCompactWindow": 350000,
  "autoMemoryEnabled": false,
  "env": {
    "DISABLE_AUTOUPDATER": "1",
    "CLAUDE_CODE_SUBAGENT_MODEL": "haiku"
  }
}
```
*(Pass `--max-budget-usd` via Sandcastle's `extraArgs` when billing to `ANTHROPIC_API_KEY`.)*

---

## 6. Static-Reference JSON & Hook-Driven JIT Context

### Why a Disk-Backed Static Pointer Beats an In-Memory JS Variable

* **Within a single Dynamic Workflow run:** JS script variables keep intermediate arrays and subagent outputs completely out of Claude's context window.
* **Across turns in a session:**
  * Dynamic Workflows are **per-run** (they execute and exit; they don't keep a live JS heap across chat turns).
  * **Code Mode (`REPL`)** cannot be used through a **gateway or proxy** (`model-gateway` Codex/AGY) and doesn't run in `-p` / Sandcastle headless sessions.
  * In-memory JS state does not survive `--resume`, `/rewind`, `/compact`, or subagent boundaries.
* **Solution — Static Disk Pointer:** Store dynamic session context in a file on disk (e.g., `~/.claude/ctx/<session_id>.json` or `.claude/scratch/ctx.json`) and reference it by a **static path**. The pointer in `CLAUDE.md` / early context never changes (100% cache-safe), while Claude or hooks query only the needed slices.

### Mining Session History to Design the JSON Schema

Inspect local transcripts (`~/.claude/projects/<project-slug>/<session-id>.jsonl`) for four patterns (note: `~/.claude/model-gateway/request-body/` only stores per-session high-water byte counts `{ "value": <max_bytes>, "observed_at": "<iso>" }` via [`lib/usage-observability.js`](../lib/usage-observability.js), not request payloads or transcripts):

1. **Oversized `tool_result` blocks (>2–4 KB)** (e.g., test/build/lint stdout, large `Grep` dumps) → store `{ status, failed_names, summary, raw_log_path }` under `test_runs` / `checks`.
2. **Files `Read` multiple times in one session** (especially post-`/compact`) → store `{ path, purpose, key_exports, line_ranges }` under `file_index` / `symbols`.
3. **Decisions & constraints lost after `/compact`** → store an append-only `decisions` / `constraints` list.
4. **Multi-item tracking** (audits, migrations, ticket queues) → store `work_items` (`[{ id, path, status, note }]`).

```bash
# Quick local audit of ~/.claude/projects/ for top tool_result byte hogs & re-read files
node -e '
const fs = require("fs"), path = require("path"), os = require("os");
const dir = path.join(os.homedir(), ".claude", "projects");
const toolSizes = {}, reads = {};
for (const proj of fs.readdirSync(dir)) {
  const p = path.join(dir, proj);
  if (!fs.statSync(p).isDirectory()) continue;
  for (const f of fs.readdirSync(p).filter(x => x.endsWith(".jsonl"))) {
    const toolNames = {};
    for (const line of fs.readFileSync(path.join(p, f), "utf8").split("\n")) {
      if (!line) continue;
      let row; try { row = JSON.parse(line); } catch { continue; }
      const content = row.message?.content;
      if (!Array.isArray(content)) continue;
      for (const b of content) {
        if (b.type === "tool_use") {
          toolNames[b.id] = b.name;
          if (b.name === "Read" && b.input?.file_path) {
            const k = `${f}:${b.input.file_path}`;
            reads[k] = (reads[k] || 0) + 1;
          }
        }
        if (b.type === "tool_result") {
          const name = toolNames[b.tool_use_id] || "unknown";
          const bytes = Buffer.byteLength(typeof b.content === "string" ? b.content : JSON.stringify(b.content || ""));
          toolSizes[name] = toolSizes[name] || { count: 0, totalBytes: 0, maxBytes: 0 };
          toolSizes[name].count++;
          toolSizes[name].totalBytes += bytes;
          toolSizes[name].maxBytes = Math.max(toolSizes[name].maxBytes, bytes);
        }
      }
    }
  }
}
console.log("Tool result sizes:", Object.entries(toolSizes).sort((a,b) => b[1].totalBytes - a[1].totalBytes));
console.log("Top re-read files in single session:", Object.entries(reads).filter(([,c]) => c > 1).sort((a,b) => b[1] - a[1]).slice(0, 15));
'
```

### Hook-Driven JIT Context Orchestrator

Once the schema is set, a fast CLI/script (e.g., `ctx-hook`, kept <50 ms) can automate context capture and JIT injection without busting the prompt cache:

| Hook Event | Role | Cache / Context Effect |
| :--- | :--- | :--- |
| **`SessionStart`** | Initializes `~/.claude/ctx/<session_id>.json` and injects the static path + schema hint via `additionalContext`. | Sets the static pointer once at turn 0. |
| **`UserPromptSubmit`** | Matches prompt keywords/paths and injects **only the relevant JSON slice** via `additionalContext`. | Appends at the **end** of the conversation—earlier prefix stays cached. |
| **`PreToolUse`** (`Read` / `Bash`) | Checks if a file/command is already indexed; injects a brief `additionalContext` hint (e.g., line ranges). | Prevents redundant full-file `Read`s. |
| **`PostToolUse`** (`Bash` / `Edit\|Write` / `Grep`) | Silently updates `edited_files`, `test_runs`, and `file_index` on disk. | Zero context added. |
| **`PreCompact`** | Flushes final structured state to disk before summarization. | Prevents data loss during compaction. |
| **`PostCompact`** / `SessionStart` (`matcher: "compact"`) | Re-injects `decisions`, `constraints`, and the static JSON pointer after compaction. | Restores working memory without re-reading files. |

**Design rules:**
1. **Append-only injection:** Always inject via `additionalContext` at turn boundaries (`UserPromptSubmit`, `PostCompact`); never edit `CLAUDE.md` mid-session.
2. **Low latency & narrow matchers:** `PreToolUse` / `PostToolUse` fire on every matched tool call (including inside subagents, identified by `agent_id`), so keep the handler <50 ms and scope matchers narrowly.
3. **Universal compatibility:** Works with `model-gateway` (Codex & AGY), Sandcastle containers, subagents, `/rewind`, and `--resume`.

---

## 7. Ecosystem Patterns, Freshness Routing & Measurement

### External JIT Memory vs. Cache-Aware Freshness Routing

* **External JIT Memory (`claude-mem`, `lore-oss`):** Treats an external DB as the source of truth and injects summaries into the prompt tail. It does not track whether full content is still verbatim in the current session's warm prefix.
* **Cache-Aware Freshness Routing (`read-once` pattern):** Treats the **warm conversation prefix itself** as a live L1 cache and uses hooks as a **cache-coherency layer**:
  * **`PostToolUse` (`Read`, `Edit|Write`, `Bash`):** Records `{ path, mtime_or_hash, offset, limit, in_prefix: true }` (scoped by `agent_id`). Marks paths stale on external/subagent edits.
  * **`PreToolUse` (`Read`):**
    * **Fresh & `in_prefix`:** Blocks/warns with a 1-line reason (*"Unchanged since read earlier in this session; use the copy in your context"*), preventing redundant tail appends while keeping the prefix cached.
    * **Stale (modified on disk):** Allows the `Read`—or better, in **diff mode**, computes and returns only the diff from the version already in context—appending only the delta at the tail.
  * **`PostCompact`:** Sets `in_prefix = false` across the manifest so post-compaction `Read`s are allowed cleanly.

**Key edge cases:**
1. **Partial reads (`offset`/`limit`):** Track ranges so reading lines `200–300` isn't blocked just because lines `1–100` were read earlier.
2. **Subagent isolation (`agent_id`):** Fresh subagents don't share the parent's prefix and must be allowed their own first `Read`.
3. **Avoid truncation + built-in dedup deadlocks:** As documented in [`claude-mem#1719`](https://github.com/thedotmack/claude-mem/issues/1719), truncating a `Read` via `PreToolUse` when a subagent modified the file can combine with Claude Code's built-in `"File unchanged since last read"` dedup to lock the parent out of the updated file—always validate `mtime`/hash before short-circuiting.

### Reference Open-Source Projects

| Project | Focus | Notable Pattern |
| :--- | :--- | :--- |
| **[`thedotmack/claude-mem`](https://github.com/thedotmack/claude-mem)** | Hook-driven JIT memory | `SessionStart` + `UserPromptSubmit` + `PreToolUse` (`file-context`) + async `PostToolUse` / `SubagentStop` |
| **[`re-cinq/lore-oss`](https://github.com/re-cinq/lore-oss)** | Ephemeral K8s / worktree agents | Pre-run `assemble_context` hydration + `Stop` hook episode capture + MCP p50/p95/p99 latency tracking |
| **[`gastownhall/beads`](https://github.com/gastownhall/beads)** | Ephemeral agent state | Git-backed structured JSONL task/memory graph surviving compaction & restarts |
| **[`Bande-a-Bonnot/Boucle-framework` (`read-once`)](https://github.com/Bande-a-Bonnot/Boucle-framework/blob/main/tools/read-once/README.md)** | Cache-aware `Read` dedup | `PreToolUse:Read` with `mtime` tracking, `READ_ONCE_DIFF=1` delta mode, and TTL-based compaction expiry |
| **[`exploreborders/claude-dcp`](https://github.com/exploreborders/claude-dcp)** | Dynamic context pruning | Tool-call signature dedup + transcript monitoring |
| **[`mksglu/context-mode`](https://github.com/mksglu/context-mode)** | Hybrid JIT indexing + sandbox | `PreToolUse`/`PostToolUse` externalization (>4–16 KB) into SQLite FTS5 (`ctx_search`), `ctx_resume` compaction journal, `/ctx-stats` |
| **[`intuit/infigraph`](https://github.com/intuit/infigraph)** | Local AST graph + LM2 memory | Rust Tree-sitter + KuzuDB call/import graph, BM25 + Model2Vec, compaction hooks, Remote HTTP MCP for containers |

### Measuring Cache Hit Rate & JIT Efficiency

* **Cache Hit-Rate & Bust Monitors:**
  * [`RobbySingh/ccproxycache`](https://github.com/RobbySingh/ccproxycache) — Reverse proxy logging per-call cache hit rate and exact bust points.
  * [`sernote/audit-prompt-caching`](https://github.com/sernote/audit-prompt-caching) — Audits prompt caching across both **Codex and Claude Code**.
  * [`motiful/cc-cache-audit`](https://github.com/motiful/cc-cache-audit) — Extracts `cache_read_input_tokens` / `cache_creation_input_tokens` from `~/.claude` JSONL logs for A/B comparisons.
  * [`waelmas/claude-stat`](https://github.com/waelmas/claude-stat) & [`ccusage/ccusage`](https://github.com/ccusage/ccusage) — Live status-line and CLI cost/cache-hit% trackers.
* **JIT & Token-Savings Benchmarks:**
  * [`ATLURI0001/Token-Tariff`](https://github.com/ATLURI0001/Token-Tariff) — Models before/after dollar savings with vs. without prompt caching.
  * [`rtk-ai/rtk`](https://github.com/rtk-ai/rtk) — Pre-context CLI output filtering with `rtk gain` tracking.
  * [`Afloat16/AI-Memory-Book`](https://github.com/Afloat16/AI-Memory-Book/blob/main/benchmarks/README.md) — Benchmarks evidence recall @ fixed token budgets (512 / 1,024 tokens) and p95 retrieval latency.
  * [`Bicameral-AI/claude-code-mode-benchmark`](https://github.com/Bicameral-AI/claude-code-mode-benchmark) & [`upstash/context7-efficiency-benchmark`](https://github.com/upstash/context7-efficiency-benchmark) — End-to-end billed token benchmarks (including cache reads/writes).

**Target KPIs:** >90% prompt cache hit rate on main sessions, minimal `cache_creation_input_tokens` spikes mid-task, <50 ms hook p95 latency, and high evidence recall within a fixed injected token budget.

### Combined Stack: Putting the Pieces Together

No single OSS tool handles every layer on its own, so the cleanest architecture composes them by responsibility:

| Layer | Tool / Pattern | Watch-Outs for `model-gateway` & Sandcastle |
| :--- | :--- | :--- |
| **Structural code graph & session/compaction memory** | **`intuit/infigraph`** | Exposes 69–82 MCP tools: use its **CLI** via `Bash` or filter to core tools (`symbol_context`, `memory_context`, `get_latest_session`) to avoid schema bloat on Codex/AGY. Use **Remote HTTP MCP** for ephemeral Sandcastle containers. |
| **Large `Bash` / `WebFetch` / `Read` (>16 KB) externalization** | **`mksglu/context-mode`** (local plugin) | Use only the free local plugin (not its hosted Gateway alongside `model-gateway`). Watch for SQLite lock timeouts (`context-mode#1401`) if many parallel subagents write concurrently. |
| **Warm-prefix `Read` dedup & delta diffs (<16 KB)** | **`read-once`** (`READ_ONCE_DIFF=1`) | Scope `in_prefix` by `agent_id` and reset on `PostCompact`. |
| **Multi-provider routing & caching** | **`model-gateway`** (`agy-toolshed-router`) | Keep `ENABLE_TOOL_SEARCH="true"`, `autoCompactWindow: 325000`, and `[1m]` picker IDs. |




# Cross-CLI Settings Validation & Router Profile Planning Reference

*Consolidated planning reference for `claude` (`2.1.332`), `codex` (`0.155.1`), `agy` (`1.5.25`), and `copilot` (`1.0.119`). This document does not change runtime behavior.*

> [!NOTE]
> **Related Planning & Policy Documents**
> - [Claude Code CLI: Cache, Token Budget & Gateway Reference](./claude-cli-cache-and-token-guide.md)
> - [Codex CLI Token & Cache Efficiency Planning Reference](./codex-cli-token-efficiency-plan.md)
> - [AGY CLI Token Efficiency, Cache Utilization & Sandbox Planning Reference](./agy-cli-token-and-cache-plan.md)
> - [Repository Ownership and Support Policy](./ownership-policy.md) & [Automated Upstream Rebase and Compatibility Plan](../plan.md)

---

## 1. `agy-toolshed-router` (`model-gateway`) Architecture

`agy-toolshed-router` is a **hybrid Anthropic-compatible gateway**, not a generic multi-protocol proxy like `LiteLLM` or `magpie`. It owns a single replacement distribution identity (see [ownership-policy.md](./ownership-policy.md)) and routes requests from Claude Code across four backend paths:

- **Public Gateway Shim (`:18764`, `PUBLIC_SHIM_PORT` / `CODEX_GATEWAY_PORT`):** Serves Anthropic-compatible `/v1/messages`, `/v1/models`, and `/healthz` endpoints in [`lib/request-worker.js`](../lib/request-worker.js) and [`lib/runtime.js`](../lib/runtime.js).
- **Codex Backend (`:18765`, `PROXY_PORT` / `CODEX_GATEWAY_PROXY_PORT`):** Delegates `gpt-*` / Codex models to the `claude-code-proxy` binary (`PROXY_BIN`).
- **Direct HTTP Backends:** Routes Grok (`claude-grok-*`, [`lib/grok-backend.js`](../lib/grok-backend.js)) and direct Gemini API calls over HTTP.
- **AGY Subprocess CLI Backend:** Routes `claude-agy-*` / `gemini-*` / `gpt-oss-*` models by spawning `agy` as a `stream-json` subprocess ([`lib/agy-backend.js`](../lib/agy-backend.js), [`lib/request-worker.js`](../lib/request-worker.js)).
- **Settings Wiring & Pins:** [`lib/settings-wiring.js`](../lib/settings-wiring.js) and [`lib/pins.js`](../lib/pins.js) manage project-local `.claude/settings.local.json` (default scope) using `STATIC_ENV_BLOCK` (`CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY`, `CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK`, `ENABLE_TOOL_SEARCH`, `CLAUDE_CODE_MAX_OUTPUT_TOKENS`) and `PIN_ALIASES` (`ANTHROPIC_DEFAULT_OPUS_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL`, `ANTHROPIC_DEFAULT_FABLE_MODEL`).
- **Usage & OTel Observability:** [`lib/usage-observability.js`](../lib/usage-observability.js) emits structured OpenTelemetry logs (`gateway.tool_result.usage`, `gateway.mcp.footprint`) to `http://127.0.0.1:4318/v1/logs` and tracks rate-limit headers and per-session context snapshots.

### CLI Support Status

| CLI | Target Version | `agy-toolshed-router` Support | Transport / Integration Model |
| :--- | :--- | :--- | :--- |
| **`claude`** | `2.1.332` | **Primary client** | Native `/v1/messages` + `/v1/models` via `ANTHROPIC_BASE_URL=http://127.0.0.1:18764` |
| **`codex`** | `0.155.1` | **Partial (API backend via `claude-code-proxy`; standalone CLI unsupported)** | Router exposes `/v1/messages` → `:18765`, whereas `codex` CLI requires `/v1/responses` (`wire_api = "responses"`) |
| **`agy`** | `1.5.25` | **Supported (subprocess backend)** | Spawned by `request-worker.js` with `stream-json` I/O |
| **`copilot`** | `1.0.119` | **Unsupported / External** *(0 matches in `lib/`)* | Runs standalone or via native BYOK `providers` / `COPILOT_PROVIDER_*`; not wired into `model-gateway` |

---

## 2. Per-CLI Settings & Validation Matrix

Use this matrix when implementing `doctor` validation checks and auditing local CLI configurations before starting router or sandboxed sessions.

| CLI (`Version`) | Config Paths & Precedence *(highest → lowest)* | Router-Compatibility Checks | Harmful / Conflicting Keys to Flag in `doctor` |
| :--- | :--- | :--- | :--- |
| **`claude`** (`2.1.332`) | 1. Process `env` (`ANTHROPIC_BASE_URL`, etc.)<br>2. CLI `--settings <json\|path>`<br>3. Project local: `.claude/settings.local.json`<br>4. Project shared: `.claude/settings.json`<br>5. User: `~/.claude/settings.json` | - Effective `ANTHROPIC_BASE_URL` resolves to `http://127.0.0.1:18764` (or RC-compat `http://api.anthropic.com`) without process-env shadowing<br>- `STATIC_ENV_BLOCK` keys match `lib/runtime.js`<br>- `PIN_ALIASES` point to valid gateway model IDs<br>- `CLAUDE_CODE_PROMPT_CACHE_TTL` matches workload (`5m` ephemeral / `1h` interactive) | - `DISABLE_PROMPT_CACHING*` or `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` (busts prefix cache)<br>- Process `ANTHROPIC_BASE_URL` shadowing `.claude/settings.local.json`<br>- Legacy `CLAUDE_CODE_AUTO_COMPACT_WINDOW=950000` (`LEGACY_ENV_BLOCK`)<br>- `model: "opusplan"` when toggling plan mode frequently (cache bust on switch)<br>- `autoMemoryEnabled: true` in ephemeral Docker containers |
| **`codex`** (`0.155.1`) | 1. CLI flags (`-c key=val`, `-m`, `-p <profile>`)<br>2. Profile overlay (`$CODEX_HOME/<profile>.config.toml` or `[profiles.<name>]`)<br>3. Project: `.codex/config.toml` (trusted)<br>4. User: `$CODEX_HOME/config.toml` (`~/.codex/config.toml`) | - `wire_api = "responses"` (`/v1/responses` over HTTP/WS); reject Chat Completions-only endpoints<br>- Model IDs align with current catalog (`gpt-6.2-sol`, `gpt-6.1-terra`, `gpt-6-luna`; `MODEL_WINDOW_POLICY` in `lib/runtime.js` still lists retired `gpt-5.6-*` IDs)<br>- Compaction keys (`model_post_turn_compact_threshold_percent`) placed at **top level** of `config.toml`, not inside `[profiles.*]` | - `reasoning_effort` (invalid key; must be **`model_reasoning_effort`**)<br>- `wire_api = "chat"` (rejected by current Codex CLI)<br>- `service_tier = "fast"` / `"ultrafast"` (2x–8x credit burn)<br>- `web_search = "live"` (or implicit via `--yolo` without explicit `web_search = "disabled"`)<br>- Defaulting `model = "gpt-6-luna"` on complex coding tasks (multi-turn retry inflation)<br>- `--ask-for-approval` (`-a`) placed *after* `exec` subcommand |
| **`agy`** (`1.5.25`) | 1. CLI flags (`--settings <json\|path>`, `--agent`, `--model`, `--effort`, `--mode`)<br>2. Workspace: `.gemini/` / `.agents/` / `AGENTS.md` / `GEMINI.md` *(avoided by `cwd: '/tmp'`)*<br>3. User: `~/.gemini/settings.json`, `~/.gemini/config/` | - Router spawns with `cwd: '/tmp'`, `--input-format stream-json`, `--output-format stream-json`, `--disable-slash-commands`, `--dangerously-skip-permissions`<br>- Minimal `--agent router-passthrough` (`tools: []`, `inheritMcp: false`, `inheritCustomizations: false`, `skills: []`)<br>- Session overrides passed via `--settings` (never persisted to user settings) | - Missing `--agent` isolation (loads ~10k–30k tokens of built-in tools, MCP schemas, and global rules per cold spawn)<br>- Unbounded `cwd` inside a repo tree (walks up to `.git` and injects `AGENTS.md`/`GEMINI.md`)<br>- `AGY_CLI_DISABLE_AUTO_UPDATE` unset in reproducible qualification runs<br>- Trusting unvalidated `~/.gemini/antigravity-cli/cache/models_cache.json` shapes |
| **`copilot`** (`1.0.119`) | 1. CLI flags (`--reasoning-effort`, `--context`, `--auto-tier`, `--disable-builtin-mcps`, `--max-ai-credits`) & `COPILOT_*` env vars<br>2. Project local: `.github/copilot/settings.local.json`<br>3. Project shared: `.github/copilot/settings.json`<br>4. User: `~/.copilot/settings.json` | - **External to `agy-toolshed-router`** (0 matches in `lib/`): must not be wired to `:18764` unless a future adapter is built<br>- Use standalone GitHub auth or BYOK `providers` / `COPILOT_PROVIDER_*` | - **`reasoningEffort`** and **`promptCacheRetention`** — **do NOT exist** in `copilot help config` (flag as invalid/typo keys; use `effortLevel` / `--reasoning-effort`)<br>- `autoTier: "fast"` (legacy fallback to `"balance"`; prefer `"efficiency"` or `"balance"`)<br>- Unbounded built-in MCPs in headless runs (omit `--disable-builtin-mcps`) |

### GitHub Copilot CLI (`1.0.119`) Verified Settings & Flags

Because Copilot CLI is **unsupported by and external to `agy-toolshed-router`**, `doctor` should validate its standalone configuration independently against keys verified in `copilot help config`, `copilot --help`, and `copilot help environment`:

- **Config files:** `~/.copilot/settings.json` (user), `.github/copilot/settings.json` (`--repo`), and `.github/copilot/settings.local.json` (`--local`).
- **Model & reasoning:** `effortLevel` (`none | minimal | low | medium | high`, CLI `--reasoning-effort <level>`), `contextTier` (`default | long_context`, CLI `--context <tier>`), `autoTier` (`efficiency | balance | intelligence`, CLI `--auto-tier <preference>`), `fusionTier` (`standard | high | max`), and `planModel` (+ `planModelProviderId`).
- **Compaction & MCP cache env vars:** `COPILOT_BACKGROUND_COMPACTION_THRESHOLD` (default `0.8`), `COPILOT_BUFFER_EXHAUSTION_THRESHOLD` (default `0.95`), and `COPILOT_MCP_TOOL_CACHE` (set `"false"` to disable process-wide MCP tool snapshot caching, or `disableToolCache: true` per server).
- **Cost & tool guardrails:** `--disable-builtin-mcps`, `--max-ai-credits <credits>`, and BYOK `providers` (or `COPILOT_PROVIDER_*` + `COPILOT_MODEL`).

---

## 3. Optimized Router Profiles

### A. Claude Code (`2.1.332`) — Local `model-gateway` vs. Sandcastle

See [claude-cli-cache-and-token-guide.md](./claude-cli-cache-and-token-guide.md) for full templates and cache-prefix rules.

- **Local interactive `model-gateway` (`.claude/settings.local.json`):** Generated via `model-gateway env --write-project`. Sets `ANTHROPIC_BASE_URL=http://127.0.0.1:18764`, `STATIC_ENV_BLOCK`, `PIN_ALIASES`, `promptCacheTtl: "1h"` (or `"5m"` for short bursts), `subagentPromptCacheTtl: "5m"`, `effortLevel: "medium"`, `CLAUDE_CODE_SUBAGENT_MODEL: "haiku"`, and `autoCompactWindow` in `325000–400000`.
- **Sandcastle ephemeral container (`.claude/settings.json`):** Uses `promptCacheTtl: "5m"`, `autoMemoryEnabled: false`, `DISABLE_AUTOUPDATER: "1"`, `autoCompactWindow: 350000`, and `--max-budget-usd <amount>` for unattended `ANTHROPIC_API_KEY` runs.

### B. Codex CLI (`0.155.1`) — `/v1/responses` Architecture Choice + `config.toml`

See [codex-cli-token-efficiency-plan.md](./codex-cli-token-efficiency-plan.md) for full `config.toml` templates and cache affinity details.

1. **Router Architecture Decision (required before wiring Codex CLI):**
   - **Option A (Bypass `agy-toolshed-router` for Codex CLI):** Claude Code uses `agy-toolshed-router` (`/v1/messages` on `:18764`), while `codex exec` talks directly to OpenAI's `/v1/responses` API (or a dedicated Responses-compatible proxy).
   - **Option B (Extend `agy-toolshed-router`):** Add a `/v1/responses` route/passthrough (including WebSocket upgrade support) to `agy-toolshed-router` and update `MODEL_WINDOW_POLICY` in `lib/runtime.js` from retired `gpt-5.6-*` IDs to current `gpt-6.2-sol` / `gpt-6.1-terra`.
2. **Optimized `config.toml` Profile (top-level `$CODEX_HOME/config.toml`):**
   - `model = "gpt-6.1-terra"` (or `"gpt-6.2-sol"`), `model_reasoning_effort = "low"`, `model_reasoning_summary = "none"`, `hide_agent_reasoning = true`, `model_verbosity = "low"`, `personality = "none"`.
   - `tool_output_token_limit = 5000`, `project_doc_max_bytes = 0` (when driven by Claude harness) or `4096`, `web_search = "disabled"`.
   - `[agents] enabled = false`, `[skills] include_instructions = false`, `[skills.bundled] enabled = false`, `[features] memories = false`, `view_image = false`, and empty/disabled `[mcp_servers]`.
   - Place `model_post_turn_compact_threshold_percent` at the **top level** (not inside `[profiles.*]`), and invoke `codex -a never exec ...` (global `-a` before `exec`).

### C. Antigravity CLI (`agy` `1.5.25`) — Minimal Passthrough via `--settings` & `--agent`

See [agy-cli-token-and-cache-plan.md](./agy-cli-token-and-cache-plan.md) for trajectory-reuse and cache-mapping plans.

- **Current router invocation (`lib/request-worker.js`):** Spawns with `cwd: '/tmp'`, `--input-format stream-json`, `--output-format stream-json`, `--disable-slash-commands`, `--dangerously-skip-permissions`, `--model <model>`, and `--effort low`.
- **Target optimized profile:**
  - Pass `--agent router-passthrough` with frontmatter `tools: []`, `skills: []`, `inheritMcp: false`, `inheritCustomizations: false` to eliminate the ~10k–30k input-token cold-process overhead.
  - Pass session-only overrides via `--settings '<json>'` (never persisted to `~/.gemini/settings.json`).
  - Default `--effort low` across newer Gemini model families when `payload.output_config.effort` is unset.

### D. GitHub Copilot CLI (`1.0.119`) — Standalone / BYOK Profile

- **Interactive / headless (`~/.copilot/settings.json` or `.github/copilot/settings.json`):**
  ```json
  {
    "effortLevel": "low",
    "contextTier": "default",
    "autoTier": "efficiency",
    "fusionTier": "standard"
  }
  ```
- **Headless / CI invocation:**
  - `COPILOT_BACKGROUND_COMPACTION_THRESHOLD=0.8`
  - `COPILOT_BUFFER_EXHAUSTION_THRESHOLD=0.95`
  - `COPILOT_MCP_TOOL_CACHE=false` (or per-server `disableToolCache: true` in ephemeral containers)
  - Flags: `--disable-builtin-mcps --reasoning-effort low --max-ai-credits <cap>`
  - For custom endpoints without GitHub Copilot billing, configure BYOK `providers` (or `COPILOT_PROVIDER_*` + `COPILOT_MODEL`) directly rather than routing through `agy-toolshed-router`.

---

## 4. Sandcastle & Multi-CLI Orchestrator Topology

When running isolated workers with [`mattpocock/sandcastle`](https://github.com/mattpocock/sandcastle) (`sandcastle.run()`), keep `agy-toolshed-router` (`model-gateway`) as the gateway for Claude/AGY/Grok traffic rather than substituting `LiteLLM` or `magpie`:

- **Network & Gateway Boundary:** Run `agy-toolshed-router` on the host (reachable via `host.docker.internal:18764`) or on an `internal: true` Docker network alongside `otel-collector` (`:4318`) and `docker/mcp-gateway`. Never mount `/var/run/docker.sock` inside Sandcastle, and harden `docker()` with `capDrop: ["ALL"]`, `pidsLimit`, `memory`, `cpus`, and `--security-opt=no-new-privileges`.
- **MCP Tool Scoping:** Use role-scoped `docker/mcp-gateway` profiles (`--servers=... --tools=...` + `--interceptor`) to avoid schema bloat. For **`infigraph`**, prefer baking the `infigraph` CLI into the image (per-worktree `.infigraph/`) or filtering to core tools rather than exposing all **69–82** MCP tool schemas.
- **Credential-Sensitive CLIs (`gh`, `gws` / `gwscli`, `clasp`):** Keep host OAuth tokens (`~/.config/gws/`, `GH_TOKEN`) out of containers; expose read-only/scoped operations via `docker/mcp-gateway` or run `gh pr create` / `clasp push` on the host after sandbox gates pass.
- **Role-to-CLI Mapping:**
  - **Triage / Plan / Explore (read-only):** `agy` (`1.5.25`) or Gemini CLI (1M+ context + `infigraph` CLI).
  - **Primary Implementation (workspace-write):** `codex` (`0.155.1`) with `model_reasoning_effort = "low"`/`"medium"` (Option A direct `/v1/responses` or Option B extended router).
  - **GitHub-Native Triage / Utility:** `copilot` (`1.0.119`) standalone/BYOK with `--disable-builtin-mcps` and `--max-ai-credits`.
  - **Adversarial Review & Escalation:** `claude` (`2.1.332`) via `agy-toolshed-router` (`:18764`) with native OTel (`lib/usage-observability.js`).

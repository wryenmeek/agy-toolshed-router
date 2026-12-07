# Codex CLI Token & Cache Efficiency Planning Reference

## Status

Planning reference incorporating adversarial review findings, grounded in official OpenAI Codex CLI / API documentation and `agy-toolshed-router` source inspection. This document does not change runtime behavior.

## Goal

Define the configuration, invocation flags, caching strategy, and container adjustments required to run **Codex CLI** (`codex` / `codex exec`) token- and cache-efficiently when:

1. Used via or alongside `agy-toolshed-router`.
2. Invoked as a worker from a **Claude Code harness inside a Sandcastle Docker sandbox**.

---

## 1. Router Architecture Decision (`agy-toolshed-router` vs. Codex CLI)

- **Current router behavior**: `lib/request-worker.js` serves Anthropic-compatible `/v1/messages` and routes Codex models through `claude-code-proxy` (forwarding reasoning effort via `output_config.effort` or `[sidequest-route ... effort=low]`).
- **Codex CLI protocol requirement**: Current Codex CLI releases **only** support `wire_api = "responses"` (`/v1/responses` over WebSocket/HTTP); `wire_api = "chat"` and Chat Completions-only endpoints are rejected ([Models](https://developers.openai.com/codex/models)).
- **Model catalog drift**: `lib/runtime.js` (`MODEL_WINDOW_POLICY`) currently lists `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`, and `gpt-6-astra`, whereas OpenAI retired `gpt-5.6-sol` and `gpt-5.6-terra` from the Codex picker on December 2, 2026 in favor of `gpt-6.2-sol` / `gpt-6.1-terra` ([Models](https://developers.openai.com/codex/models)).
- **Required architectural choice** before implementation:
  - **Option A (Bypass router for Codex CLI)**: Claude Code uses `agy-toolshed-router` (`/v1/messages`), while `codex exec` inside Sandcastle talks directly to OpenAI's Responses API (or a dedicated Responses-compatible proxy).
  - **Option B (Extend router)**: Add a `/v1/responses` route/passthrough (including WebSocket upgrade support) to `agy-toolshed-router` and update `MODEL_WINDOW_POLICY`.

---

## 2. Token-Efficiency Settings (`config.toml` & `codex exec`)

### Core `config.toml` Levers

| Area | Setting | Recommended Value | Rationale & Source |
| :--- | :--- | :--- | :--- |
| **Model** | `model` / `-m` | `"gpt-6.1-terra"` or `"gpt-6.2-sol"` (use `"gpt-6-luna"` only for extraction/simple edits) | `gpt-6-luna` is 2.5 / 12.5 credits per 1M in/out vs `gpt-6.1-terra` (25 / 125) and `gpt-6.2-sol` (50 / 250) ([Pricing](https://developers.openai.com/codex/pricing)). **Avoid defaulting to `gpt-6-luna` on non-trivial coding**: failed edit/test loops multiply total turns and burn more tokens than `terra`/`sol` at `low` effort. |
| **Speed tier** | `service_tier` | *unset* (`default`) | `"fast"` costs **2x–2.5x** usage/credits and `"ultrafast"` costs **3x–8x** ([Pricing](https://developers.openai.com/codex/pricing), [Fast and Ultrafast modes](https://developers.openai.com/codex/agent-configuration/speed)). |
| **Reasoning effort** | `model_reasoning_effort` | `"low"` (or `"medium"`) | Higher effort generates more reasoning tokens and takes longer ([Models](https://developers.openai.com/codex/models), [Sample Configuration](https://developers.openai.com/codex/config-file/config-sample)). |
| **Reasoning summary** | `model_reasoning_summary` | `"none"` | Disables reasoning summary generation (`auto \| concise \| detailed \| none`) ([Sample Configuration](https://developers.openai.com/codex/config-file/config-sample)). |
| **Reasoning display** | `hide_agent_reasoning` | `true` | Suppresses reasoning events in TUI and `codex exec` output ([Configuration Reference](https://developers.openai.com/codex/config-file/config-reference)). |
| **Output verbosity** | `model_verbosity` | `"low"` | Controls text verbosity for Responses API models (`low \| medium \| high`; default `"medium"`) ([Sample Configuration](https://developers.openai.com/codex/config-file/config-sample), [Advanced Configuration](https://developers.openai.com/codex/config-file/config-advanced)). |
| **System prompt** | `personality` | `"none"` | Omits the built-in Personality section from model instructions ([Configuration Reference](https://developers.openai.com/codex/config-file/config-reference), [Config basics](https://developers.openai.com/codex/config-file/config-basic)). |
| **Tool output cap** | `tool_output_token_limit` | `4000`–`6000` | Caps tokens stored per tool output (sample uses `12000`) ([Sample Configuration](https://developers.openai.com/codex/config-file/config-sample)). **Caveat**: per-tool-call only, and `code_mode` paths can bypass it (`openai/codex#42367`), so still instruct the agent to filter noisy test/build output. |
| **Project docs** | `project_doc_max_bytes` | `0` (in Claude harness) or `4096` | Limits `AGENTS.md` bytes embedded on turn 1 (default `32768`) ([Sample Configuration](https://developers.openai.com/codex/config-file/config-sample), [Pricing](https://developers.openai.com/codex/pricing)). |
| **Web search** | `web_search` | `"disabled"` | Turns off the web search tool (default `"cached"`; note `--yolo` / full-access defaults web search to `"live"` unless explicitly set) ([Web search](https://developers.openai.com/codex/web-search), [Sample Configuration](https://developers.openai.com/codex/config-file/config-sample)). |
| **Multi-agent** | `[agents] enabled` | `false` | Disables multi-agent spawning tools (default `true`) ([Configuration Reference](https://developers.openai.com/codex/config-file/config-reference), [Subagents](https://developers.openai.com/codex/agent-configuration/subagents)). |
| **Skills** | `[skills] include_instructions` | `false` | Omits the automatic skills instructions block (default `true`); also cap `max_context_tokens` (default 2% of context window, max `10000`) and disable bundled skills via `[skills.bundled] enabled = false` ([Configuration Reference](https://developers.openai.com/codex/config-file/config-reference), [Build skills](https://developers.openai.com/codex/build-skills), [Sample Configuration](https://developers.openai.com/codex/config-file/config-sample)). |
| **Memories & Vision** | `[features] memories`, `view_image` | `false` | Keeps memories off and disables the built-in image viewer when vision isn't needed ([Sample Configuration](https://developers.openai.com/codex/config-file/config-sample)). |
| **MCP servers** | `[mcp_servers]` | Empty / `enabled = false` | Every MCP server adds context to messages and consumes usage; disable unused servers or narrow via `enabled_tools`, `omit_tools_from = ["direct"]`, `tool_input_schema_max_bytes` (default `5000`), and per-tool `output_token_limit` ([Pricing](https://developers.openai.com/codex/pricing), [Sample Configuration](https://developers.openai.com/codex/config-file/config-sample)). |

### `codex exec` Invocation Rules

- **Approval flag placement**: `--ask-for-approval` (`-a`) is a global flag on `codex` ([Developer commands](https://developers.openai.com/codex/developer-commands)) and has had subcommand parsing issues when placed *after* `exec` (`openai/codex#13614`). Prefer `-c approval_policy="never"` or `codex -a never exec ...`.
- **Other key flags**:
  - `--profile <name>` (`-p`): Layers `$CODEX_HOME/<name>.config.toml` on top of base config ([Developer commands](https://developers.openai.com/codex/developer-commands)). **Caveat**: Put compaction settings (`model_post_turn_compact_threshold_percent`) at the **top level** of `$CODEX_HOME/config.toml` rather than inside a profile, as some versions ignore compaction keys in profiles.
  - `--ephemeral`: Avoids persisting session rollout files to disk ([Non-interactive mode](https://developers.openai.com/codex/non-interactive-mode)); omit when you intend to `resume`.
  - `--json`: Emits JSONL events including `thread.started` (capture `session_id` here for safe resume) ([Non-interactive mode](https://developers.openai.com/codex/non-interactive-mode)).
  - `-o` / `--output-last-message <path>`: Writes only the final response to a file ([Developer commands](https://developers.openai.com/codex/developer-commands)).

---

## 3. Maximizing Prompt Cache Utilization

On GPT-5.6+ / GPT-6.x, cached input tokens cost **0.05×–0.1×** the uncached rate (**90%–95% discount**), while 30-minute cache writes cost **1.25×** (and 12-hour writes cost **2.5×** on the Responses API) ([Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)).

### Prefix Stability Rules (Append-Only)

Prompt caching matches from the beginning of the rendered prompt:
`Hidden system instructions` → `Tools` → `Developer / AGENTS.md` → `Conversation history` ([Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)).

1. **Keep the prefix unchanged**: Modifying earlier history, changing `model`, `tools`, `parallel_tool_calls`, `reasoning.effort`, or `text.verbosity` invalidates cache reuse from the first changed token onward—and on newer frontier models causes the API to **drop subsequent reasoning items**, forcing re-reasoning ([Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching), [Keep the prefix unchanged](https://developers.openai.com/api/docs/guides/keep-prefix-unchanged)).
2. **Keep `[mcp_servers]`, `AGENTS.md`, and `developer_instructions` static**: Never inject timestamps, dynamic git diffs, or per-ticket metadata into `AGENTS.md` or `developer_instructions`. Append dynamic data only in the newest user message ([Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)).
3. **GPT-6.2+ Responses API `instructions` caveat**: Starting with GPT-6.2, top-level `instructions` are appended *after* `input` (beyond cache breakpoints) and billed uncached every turn. Custom routers constructing Responses API payloads should place reusable instructions in the initial `developer` message in `input` ([Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)).

### Session Affinity, Minimum Length, & Compaction Tradeoff

- **Session affinity (`prompt_cache_key`)**: Codex CLI ties `prompt_cache_key` to its conversation ID. Never hash the full message list per turn as a cache key. Keep traffic per `prompt_cache_key` at or below **~15 RPM** to avoid overflow routing to machines without the KV cache ([Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)).
- **1,024-token minimum & the cost trap**: GPT-5.6+ requires **1,024 visible input tokens** before caching activates (hidden OpenAI system tokens do not count). A shared prefix between ~221 and 1,023 tokens gets **zero** cache discount—either keep one-shot prefixes very small (< ~220 tokens) or ensure reusable prefixes exceed 1,024 tokens ([Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)).
- **30-minute rolling TTL**: Default GPT-5.6+ cache lifetime is **30 minutes**, refreshed on each read ([Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)).
- **Compaction vs. Cache tradeoff**: Compaction rewrites conversation history and **resets cache reuse** from the compacted point onward ([Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching), [Keep the prefix unchanged](https://developers.openai.com/api/docs/guides/keep-prefix-unchanged)).
  - For **one-shots / short context**: set `model_post_turn_compact_threshold_percent = 70` at top-level `config.toml` ([Sample Configuration](https://developers.openai.com/codex/config-file/config-sample)).
  - For **maximum cache reuse in multi-turn sessions**: leave `model_post_turn_compact_threshold_percent` unset (`0`) so Codex uses its default ~90% threshold.

---

## 4. Sandcastle Docker Sandbox + Claude Harness Adjustments

When a Claude Code harness runs inside a **Sandcastle Docker container** (bind-mounted git worktree per run) and invokes `codex exec`:

1. **Disable Codex’s inner Linux sandbox**:
   - Codex's Linux sandbox uses `bwrap` + seccomp, which fails inside unprivileged Docker containers. Make the Sandcastle container the security boundary and run with `--sandbox danger-full-access` and `-c approval_policy="never"` ([Non-interactive mode](https://developers.openai.com/codex/non-interactive-mode), [Configuration Reference](https://developers.openai.com/codex/config-file/config-reference)).
   - Explicitly set `web_search = "disabled"` in `config.toml` so full-access mode does not default web search to `"live"` ([Sample Configuration](https://developers.openai.com/codex/config-file/config-sample)).
2. **Seed a writable `$CODEX_HOME` (don't mount it read-only if resuming)**:
   - Fresh containers lack `~/.codex/config.toml` and fall back to defaults. Seed `$CODEX_HOME/config.toml` inside a **writable** container directory (e.g., `/tmp/codex-home` copied from a baked template at container start). A read-only `$CODEX_HOME` blocks SQLite/session writes and breaks `codex exec resume`.
   - Pass `--trust` if loading project-scoped `.codex/config.toml` in a newly created worktree ([Non-interactive mode](https://developers.openai.com/codex/non-interactive-mode)).
3. **Mount the Sandcastle worktree to a fixed container path (`/workspace`)**:
   - Codex embeds `cwd` in its prompt context. Changing the mounted worktree path per container busts cross-container prefix caching; always bind-mount to a fixed path like `/workspace`.
   - **Important**: Cross-container caching only activates if the shared static prefix is **≥ 1,024 visible tokens**. If you strip `AGENTS.md`, skills, and MCPs down to ~100 tokens for single-shot runs, cross-container caching won't trigger regardless of mount path—optimize for minimal prompt size (< ~220 tokens) in that case instead ([Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)).
4. **Avoid `CLAUDE.md` + `AGENTS.md` double-tax**:
   - Because Claude's harness already loaded `CLAUDE.md` and repo context, set `project_doc_max_bytes = 0` (or `2048` if a tiny coding-style-only `AGENTS.md` is used), `[skills] include_instructions = false`, `[skills.bundled] enabled = false`, and `[mcp_servers]` empty.
5. **Safe multi-turn `codex exec resume` inside the container**:
   - Omit `--ephemeral`, capture `session_id` from `--json` (`thread.started`), and resume with:
     ```bash
     codex -a never exec resume <SESSION_ID> -m <model> -c model_reasoning_effort="low" "<follow-up>"
     ```
   - Passing `-m` and `-c model_reasoning_effort=...` explicitly prevents `resume` from silently reverting to `config.toml` defaults (`openai/codex#32061`), and using `<SESSION_ID>` avoids `--last` races if Claude runs parallel workers.
6. **Container credentials & networking**:
   - **Security warning**: With `--sandbox danger-full-access`, shell commands run by Codex can read `$CODEX_HOME/auth.json` on disk. Never share a single writable `auth.json` across parallel containers (token refresh races), and restrict container egress (or use a host-side proxy that injects credentials only for `api.openai.com`) ([Maintain Codex account auth in CI/CD](https://www.codex-docs.com/en/docs/auth/ci-cd-auth)).
   - Allow WebSocket upgrades to `api.openai.com` / `chatgpt.com` (or use `host.docker.internal` with `--add-host=host.docker.internal:host-gateway` on Linux if routing to a host Responses proxy).

---

## 5. Reference Configurations

### A. Minimal-Token Top-Level `$CODEX_HOME/config.toml` (One-Shot / Sandcastle Worker)

```toml
model = "gpt-6.1-terra"
model_reasoning_effort = "low"
model_reasoning_summary = "none"
model_verbosity = "low"
personality = "none"
hide_agent_reasoning = true
approval_policy = "never"
sandbox_mode = "danger-full-access"   # ONLY inside an isolated Docker/VM sandbox

tool_output_token_limit = 4000
model_post_turn_compact_threshold_percent = 70
project_doc_max_bytes = 0
web_search = "disabled"
check_for_update_on_startup = false

[features]
view_image = false
memories = false

[agents]
enabled = false

[skills]
include_instructions = false
max_context_tokens = 500

[skills.bundled]
enabled = false

[mcp_servers]
```

### B. Cache-First Adjustment (Multi-Turn `codex exec resume` Sessions)

Use the same base config, **except**:
- Omit/remove `model_post_turn_compact_threshold_percent` (leave at default ~90% so compaction doesn't reset the prefix cache mid-workflow).
- Keep `model`, `model_reasoning_effort`, `model_verbosity`, and `[mcp_servers]` constant across all `resume <SESSION_ID>` calls.
- Keep `$CODEX_HOME` writable per container and omit `--ephemeral`.

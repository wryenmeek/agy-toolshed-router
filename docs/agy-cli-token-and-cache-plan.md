# AGY CLI token efficiency, cache utilization, and sandbox planning reference

## Status

Planning reference. This document consolidates research from the official Antigravity CLI (`agy`) documentation and current router code; it does not change runtime behavior.

## Goal

Reduce per-turn token overhead and maximize prompt cache hit rates when routing Claude Code traffic through `agy` CLI—both on a local host and when Claude Code runs inside a Sandcastle Docker Sandbox.

## Current implementation boundary

- [`lib/request-worker.js`](../lib/request-worker.js#L1988-L2020) spawns a fresh `agy` child process per `/v1/messages` request with:
  - `--input-format stream-json --output-format stream-json`
  - `--disable-slash-commands`
  - `--dangerously-skip-permissions`
  - `--model <model>`
  - `--effort low` (only defaulted when `payload.output_config.effort` is unset and `model` matches `gemini-3.1` or `gemini-3.[678]`)
  - `cwd: '/tmp'`
- [`lib/agy-backend.js`](../lib/agy-backend.js#L452-L503) (`buildAgyPrompt`) serializes `payload.system`, `payload.tools`, and the entire `payload.messages` array into a single `user` event on every request.
- [`lib/agy-backend.js`](../lib/agy-backend.js#L48-L65) (`agyDirectory`, `agyChildEnv`): `CODEX_GATEWAY_AGY_HOME` is an internal router variable read only by `agyDirectory()` for `cache/models_cache.json`. `agy` CLI itself reads `AGY_HOME` and `AGY_CONFIG_DIR`, and `agyChildEnv()` restricts the child environment to 14 allowlisted keys (stripping `HTTP_PROXY`/`HTTPS_PROXY` unless explicitly forwarded).
- [`lib/agy-backend.js`](../lib/agy-backend.js#L505-L559) (`createAgyCliStreamTransformer`), [`lib/agy-backend.js`](../lib/agy-backend.js#L286-L295) (`anthropicUsage`), and [`lib/request-worker.js`](../lib/request-worker.js#L2172-L2175) (non-streaming CLI `usage` object): do not map `usage.cache_read_tokens` (CLI) or `usageMetadata.cachedContentTokenCount` (Gemini API) to Anthropic's `cache_read_input_tokens`, and non-streaming CLI responses also omit `reasoning_tokens` (`output_tokens_details`). Additionally, `createAgyCliStreamTransformer` has no CLI `tool_use` translation.
- [`lib/request-worker.js`](../lib/request-worker.js#L424-L451) already extracts Claude Code session identity (`x-claude-code-session-id` header or `metadata.user_id`).

## Why current token usage is high and cache hits are zero

1. **Per-invocation `agy` overhead (~10k–30k input tokens):** By default, `agy` loads its own system prompt, built-in tool schemas (`run_command`, `write_to_file`, etc.), user MCP server schemas (`~/.gemini/config/mcp_config.json`), and global rules/skills (`~/.gemini/GEMINI.md`, `~/.gemini/AGENTS.md`, `~/.gemini/config/`). Official headless examples show **30,384 `input_tokens`** (`10,415` in minimal runs) for a 1-word prompt on a cold process.
2. **Double context serialization:** Because `buildAgyPrompt` already embeds Claude Code's `system` prompt and `tools` JSON schemas into the user prompt, `agy`'s own tools, MCP schemas, and rules are redundant overhead.
3. **Cold process per request (`cache_read_tokens = 0`):** Spawning a new `agy` process and re-sending the entire flattened history as a single turn prevents Antigravity's backend from reusing the previous trajectory's prefix cache. Official two-turn `stream-json` examples show turn 2 dropping from `30,384` uncached input tokens to `278` new + `30,214` `cache_read_tokens`.

---

## 1. Token-efficiency settings and CLI flags

### Keep (already implemented)
- `cwd: '/tmp'`: Prevents `agy` from walking a repository tree up to `.git` to load `.agents/`, `AGENTS.md`, or `GEMINI.md`.
- `--disable-slash-commands`: Prevents `/` text in prompts from expanding skills or slash commands.
- `--dangerously-skip-permissions`: Auto-approves tool permission requests and bypasses `PreToolUse` hooks in headless runs.

### Add / tune
1. **Stripped-down custom `--agent <name>`:**
   Define a minimal passthrough agent using documented agent frontmatter (custom agents live under `~/.gemini/config/agents/router-passthrough.md`, `.agents/agents/`, or `$AGY_CONFIG_DIR/agents/` when `AGY_CONFIG_DIR` is set):
   ```markdown
   ---
   name: router-passthrough
   description: Minimal passthrough agent for model-gateway router.
   mainAgent: true
   subagent: false
   tools: []
   skills: []
   inheritMcp: false
   inheritCustomizations: false
   ---
   Follow the system instructions and prompt provided in the user message directly.
   ```
   - `tools: []`: Empty `tools: []` in a custom agent may still leave built-in tools enabled; verify against `agy 1.5.25` and use `disabled_tools` or a minimal allowlist if needed. (Note also that `createAgyCliStreamTransformer` has no CLI `tool_use` translation.)
   - `inheritMcp: false` blocks loading MCP server tool schemas.
   - `inheritCustomizations: false` and `skills: []` block loading global/workspace rules, skills, and hooks.
   - Pass `--agent router-passthrough` in `cliArgs`.

2. **Default `--effort low` on unsuffixed newer model families:**
   When `payload.output_config.effort` is unset, extend the `--effort low` default beyond `gemini-3.1` / `gemini-3.[678]` to unsuffixed `gemini-4-*` models (`gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen`, `gemini-pro-orchestrator-argon`, etc.) to avoid default `medium`/`high` `thinking_tokens`.
   - Models such as `gemini-4-{neon,carbon,hydrogen}-{low,medium,high[,xhigh]}` and `claude-*-5-5-*` encode effort in the model ID suffix; `--effort` defaulting in `lib/request-worker.js` must gate on unsuffixed models (and note that `max` is unsupported on Gemini 4).

3. **Ephemeral per-session settings via `--settings <json-or-file>`:**
   Prefer `agy 1.5.25`'s native `--settings <json-or-file>` flag for router calls (ephemeral per-session settings that are never saved to disk) instead of mutating `~/.gemini/antigravity-cli/settings.json`:
   - `"disableSlashCommands": true`
   - `"historySize": 0` (avoids writing prompt history to disk)
   - `"agentMode": ""` and `"enableTerminalSandbox": false` (avoids sandbox setup when tools are disabled)
   - `"showTips": false`, `"showFeedbackSurvey": false`

4. **Environment isolation (`CODEX_GATEWAY_AGY_HOME` → `AGY_HOME` / `AGY_CONFIG_DIR`) and proxy forwarding:**
   - Because `CODEX_GATEWAY_AGY_HOME` is only read by `agyDirectory()` in `lib/agy-backend.js`, `agyChildEnv()` / `spawn` must explicitly map `CODEX_GATEWAY_AGY_HOME` → `AGY_HOME` (and `AGY_CONFIG_DIR` when isolating custom agents/customizations) so the `agy` child process actually uses the isolated directory.
   - `agyChildEnv()` currently restricts the child environment to 14 keys, stripping `HTTP_PROXY`/`HTTPS_PROXY` unless explicitly forwarded.

---

## 2. Cache-utilization architecture

### Session-keyed trajectory reuse + delta-only turns
Key an `agy` session map on `(sessionId, agentId, model, effort)` using Claude Code's `x-claude-code-session-id` / `metadata.user_id`:

- **Option A — Persistent `stream-json` worker pool (preferred):**
  Keep `agy --input-format stream-json --output-format stream-json` alive in an idle-TTL pool (e.g., 5–10 minutes).
  - **Turn delimiting:** Delimit each turn on `ev.event === 'result'` rather than `child.on('close')` (which only fires on process exit); one-shot mode should still call `child.stdin.end()`.
  - **Turn 1:** Send `system` + `tools` + initial `messages` in the first `{"event":"user",...}` line.
  - **Turn N (append-only):** Send **only the newly appended messages** (`messages.slice(lastSentCount)`), omitting `system`, `tools`, and earlier `messages`.
- **Option B — Stateless process with `--conversation <id>`:**
  Save `conversation_id` from `init`/`result` and pass `--conversation <id>` on subsequent turns, sending only delta messages. Avoids idle processes at the cost of per-turn startup latency.

### Prefix divergence & compaction handling
Store a digest of `(system, tools, messages[0..lastSentCount-1])` per cached session:
- If `messages.length < lastSentCount` or the prefix hash changes (e.g., `/rewind`, `/compact`, or branch edit), close/evict the cached `agy` session and start a fresh one with the full prompt.
- Changing `model` or `effort` naturally misses the `(sessionId, agentId, model, effort)` key and starts a clean session.

### Prefix stability
- Pairing `cwd: '/tmp'` with `--agent` (`inheritMcp: false`, `inheritCustomizations: false`, `tools: []`) prevents `agy` from mutating its own system prefix mid-session (rules and skills are otherwise re-evaluated every turn).
- Keep turn-1 serialization of `system` and `tools` deterministic.

### Observability & disk cleanup
- **Surface cache and reasoning metrics:** Map `usage.cache_read_tokens` (CLI) and `usageMetadata.cachedContentTokenCount` (Gemini API) to Anthropic `cache_read_input_tokens` across [`lib/agy-backend.js`](../lib/agy-backend.js#L286-L295) (`anthropicUsage`), [`lib/agy-backend.js`](../lib/agy-backend.js#L545-L559) (`createAgyCliStreamTransformer`), and [`lib/request-worker.js`](../lib/request-worker.js#L2172-L2175) (non-streaming CLI `usage` object, which also needs `output_tokens_details.reasoning_tokens`).
- **Disk cleanup:** When using `--conversation` or persistent `stream-json` under `AGY_HOME` (mapped from `CODEX_GATEWAY_AGY_HOME`), periodically run `agy conversations clean` with non-interactive flags (`--yes`, `--older-than`, `--keep-recent`, `--dry-run`) or prune expired session directories so SQLite/WAL files do not accumulate unboundedly.

---

## 3. Sandcastle Docker Sandbox considerations

Sandcastle runs `claude --print --output-format stream-json` inside ephemeral Docker containers with bind-mounted git worktrees.

### Topology A: Router & `agy` on the host (container `claude` → `host.docker.internal:18764`)
- **Session/cache persistence:** `agy` processes and conversation state survive container teardown.
- **Within a single `sandcastle.run()`:** Claude's multi-turn tool-use loop keeps the same `session_id`, so persistent `stream-json` / `--conversation` reuse yields full cache hits across turns.
- **Across `sandcastle.run()` iterations:** Each iteration starts a fresh `claude --print` (and usually a new `session_id` unless `--resume` is used), so turn 1 of a new iteration starts a new `agy` session.

### Topology B: Router & `agy` inside the Docker container
- **Prefer in-memory `stream-json` pool:** Container filesystems (`~/.gemini/antigravity-cli/`) are wiped when the container exits. An in-memory `stream-json` pool gives full multi-turn cache reuse within `sandcastle.run()` without needing volume mounts.
- **Parallel worktrees — never use `-c` / `--continue`:** If multiple containers share a mounted `AGY_HOME` (or `CODEX_GATEWAY_AGY_HOME` mapped to `AGY_HOME`), `last_conversations.json` keys the most recent conversation by `cwd` (`/tmp`), causing parallel containers to collide. Always use explicit `--conversation <id>` or dedicated `stream-json` child processes.
- **Auth without an OS keyring:** Docker containers lack macOS Keychain / Linux secret services. Use `GEMINI_API_KEY` (Gemini API models only) or mount/proxy `~/.gemini/antigravity-cli/` OAuth credentials (or keep `agy` on the host).
- **Nested sandboxing:** Unprivileged user namespaces (`nsjail`) are typically disabled inside Docker, so `agy`'s `--sandbox` / `--mode=auto` falls back to `default` (`request-review`). Keep `--dangerously-skip-permissions` on the router's `agy` invocation and treat the Sandcastle container as the security boundary.
- **Worktree isolation:** Keep `cwd: '/tmp'` when spawning `agy` inside the container so `agy` does not read `.agents/`, `AGENTS.md`, or `GEMINI.md` from Sandcastle's mounted worktree.

---

## Sources

- [Antigravity CLI reference](https://antigravity.google/docs/cli/reference/)
- [Antigravity CLI headless mode](https://antigravity.google/docs/cli/headless/)
- [Antigravity CLI execution modes](https://antigravity.google/docs/cli/modes/)
- [Antigravity CLI agents (`/agents`)](https://antigravity.google/docs/cli/commands/agents/)
- [Antigravity customization discovery](https://antigravity.google/docs/customization-discovery/)
- [Antigravity build plugins / subagent frontmatter](https://antigravity.google/docs/build-plugins/)
- [Antigravity managing conversations](https://antigravity.google/docs/cli/conversations/)
- [Antigravity terminal sandbox](https://antigravity.google/docs/sandbox/)

# AI Coding Agent Infrastructure: Planning Reference

*Consolidated from session research (December 2026)*

---

## 1. Local Proxies & Gateways

### Architectural Trade-offs

| Approach | Examples | Harness Ownership | Auth / ToS Posture | Telemetry & Cost Control |
| :--- | :--- | :--- | :--- | :--- |
| **Subprocess CLI Proxy** | [`agy-toolshed-router`](../README.md), `claude-max-api-proxy`, `openclaw-claude-proxy`, `gemini_proxy` | **Two harnesses** (outer client + inner CLI runtime) | **Safer** (official CLI handles its own OAuth) | **Split** (outer sees routes/bytes; inner CLI owns tokens/cache) |
| **Direct-Inference Gateway** | `CLIProxyAPI`, `magpie`, `9router`, `antigravity-claude-proxy` | **Single harness** (your preferred CLI owns 100%) | **Fragile / ToS risk** (extracted OAuth / internal endpoints) | **Unified** (exact `usage`, cache hits, quotas on the wire) |
| **Pure Config Manager** | `coder-config`, `agentsync`, `skillshare` | Native CLIs only | Native CLIs only | **Fragmented** (native per-CLI logs; helps via MCP/rule scoping) |

> [!NOTE]
> A pure config manager can fix **double-config drift** (syncing MCPs, `AGENTS.md`, skills, permissions), but it **cannot** fix subprocess-proxy runtime issues (cache busting, spawn latency, split telemetry, or lost API parameters).

### Deep-Dive Comparison: `magpie` vs. `9router` vs. `CLIProxyAPI`

| Dimension | `CLIProxyAPI` | `magpie` | `9router` |
| :--- | :--- | :--- | :--- |
| **Runtime** | Headless Go engine + SDK | All-in-one Go gateway + GUI/TUI/CLI | Next.js / Node.js app + dashboard |
| **Config Mgmt** | None (use `ProxyPal`, `EasyCLIProxyAPI`, `Quotio`) | Rewrites 50+ agent configs atomically + profiles | Manual endpoint (`:20128/v1`) |
| **Fallback** | Multi-account pool, **no silent model downgrade** | Account failover + nested routing groups + intent routing | **3-tier waterfall** (Subscriptions → Cheap → Free) |
| **Payload** | Pass-through fidelity (`cache_control` preserved) | Optional **local privacy masking** (rules + 1.6 GB model) | **RTK Token Saver** (compresses `tool_result`s) + Caveman |
| **Telemetry** | Management API v8 + external SQLite panels | Built-in cost/quota tracking + **OTLP export** | Built-in quota countdown + cost/tier UI |

**Key Gotchas:**
- **`CLIProxyAPI`:** Round-robin breaks Anthropic 5m prompt caching unless **session affinity** is enabled; strict pass-through causes `400`s on parameter mismatches (`max_tokens` vs `max_completion_tokens`, `defer_loading`, `metadata`) until `payload.filter` is configured; datacenter egress IPs hit Antigravity Gemini regional blocks; 5 bad management keys trigger a 30m IP ban.
- **`magpie`:** Gateway (`127.0.0.1:3425`) is a single point of failure for wired agents; config-patching across 50+ apps is fragile (some must be closed, some must be running); no `/v1/files` endpoint (forces inline base64 images); auto-scans local CLI sign-ins/Keychain unless `MAGPIE_NO_ACCOUNTS=1` is set; does not manage MCPs/rules/skills.
- **`9router`:** OpenAI→Claude usage normalization can skew/zero cache-hit reporting; HTTP `200` soft-errors from relays can halt fallback; RTK/modality stripping alters payloads; free tiers are volatile/throttled; heavy Next.js runtime/build footprint.

---

## 2. Multi-Agent CLI Orchestrators

| Project | Architecture | Strengths | Key Gotchas & Assumptions |
| :--- | :--- | :--- | :--- |
| **`Enderfga/claw-orchestrator`** (`clawo`) | Headless Node 22+ runtime (CLI, MCP, ACP, A2A, HTTP) | Cross-engine delegation (`claude`, `codex`, `agy`, `grok`, `opencode`), planner/executor split, `fallbackEngines`, session-scoped MCPs, `maxBudgetUsd` across trees, per-turn JSONL ledger, independent verification contracts | Privileged local daemon (`~/.openclaw/server-token`); tight coupling to upstream CLI flags/versions; single-user local runtime; no native TUI pane takeover |
| **`awslabs/cli-agent-orchestrator`** (CAO) | Python `cao-server` + `tmux` sessions | Role-based tool restrictions, workflows, OTel support, Kiro Crew & AWS/EKS scaling | **Asymmetric enforcement:** Hard on Claude/Kiro/Copilot/OpenCode/Grok, **Soft (prompt-only)** on Codex/`agy`/Kimi; OTel silently no-ops without `otel` extra; no built-in dollar budgets or cross-vendor failover; Kiro-first defaults |
| **`OrchestratorInc/agent-orchestrator`** (`ao`) | Go daemon + Desktop/Web/Mobile + Cloud | 35+ CLIs, Kanban (`Working → Needs you → In review → Ready to merge`), auto-routes CI/review comments to owning worktree | Worktree cleanup/orphan/stale-path edge cases; fork-remote PR attribution gaps; non-anonymous PostHog telemetry **ON by default**; assumes GitHub PRs on `origin`; no subscription pooling/failover |
| **`stablyai/orca`** | Electron IDE + `orca` CLI + Mobile | 40+ CLIs in parallel git worktrees, embedded browser, batch diff comments, Slack/Linear/GitHub triggers | **Permission-bypass flags ON by default** (`--dangerously-skip-permissions`, etc.) despite worktrees not isolating processes/network/credentials; telemetry ON by default; cloud relay via US/HK; CPU/timeout issues at high worktree counts |
| **`ryderderder/orchestrator`** | Single-file Python + `tmux` | Official CLIs only (`claude`, `codex`, `grok`, `gemini`, `agy`), quota-aware routing (`orchestrator route`) | Minimal UI/ledger; relies on whatever quota data each CLI exposes |
| **`dspv/caprock`** | Desktop + phone ledger | Sidecar that tracks subscription headroom and **cost per PR/session** across `Orca`/`Herdr` | Ledger/supervision only (pairs with a runner) |

---

## 3. Target Stack: Docker Sandcastle + MCP Gateway + OTel

Using [`mattpocock/sandcastle`](https://github.com/mattpocock/sandcastle) (`sandcastle.run()`) with Docker gives you **git worktree isolation + OS/container sandboxing** without monolithic IDE lock-in.

```
[ Host Orchestrator (TypeScript / sandcastle.run()) ]
         │
         ├──► [ Sandcastle Container ]  (network: agent-internal, internal: true)
         │       ├── Worktree bind mount (.sandcastle/worktrees/<id>)
         │       ├── infigraph CLI (baked in image, per-worktree .infigraph/)
         │       └── Env: virtual gateway key + OTel endpoint + MCP bearer token
         │
         ├──► [ LLM Gateway Container ]  (LiteLLM Proxy or magpie)
         │       ├── Holds real API keys / OAuth outside sandbox
         │       └── Enforces max_budget, rate limits, fallbacks → OTel / Langfuse
         │
         ├──► [ OTel Collector ] ──► OpenObserve / Langfuse / Grafana+Prometheus
         │
         └──► [ docker/mcp-gateway ]  (Role-scoped profiles: --profile / --servers --tools)
                 ├── github-official (read/issue-scoped)
                 ├── google-workspace / apps-script MCP (host-side OAuth)
                 └── --interceptor (policy & audit logging)
```

### Configuration Checklist
1. **Network & Egress:**
   - Put `otel-collector`, `litellm`/`magpie`, and `docker/mcp-gateway` on a Docker network with `internal: true`.
   - Pass `network: "<network-name>"` to Sandcastle's `docker()` provider. Never mount `/var/run/docker.sock` inside Sandcastle.
2. **Sandcastle `docker()` Hardening:**
   - Set `memory`, `cpus`, `pidsLimit`, `capDrop: ["ALL"]`, `user`, and `runArgs: ["--security-opt=no-new-privileges", "--init"]` (added post-v0.18.0 in `#1814`).
   - Verify your Sandcastle version keeps `env` values off `docker run` CLI argv (`#1814`). Pass only **virtual gateway keys** into `.sandcastle/.env`.
3. **Agent OTel & Cost Attribution:**
   - Set `CLAUDE_CODE_ENABLE_TELEMETRY=1`, `OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318`, and `OTEL_RESOURCE_ATTRIBUTES=service.name=sandcastle-worker,repo=<repo>,ticket=<id>`.
   - **Avoid double-counting:** Use the LLM Gateway for **token/dollar budgets** and agent OTel for **tool/session/MCP spans**.
4. **Dynamic MCP Scoping (`docker/mcp-gateway`):**
   - **Preferred:** Run 3–4 long-lived role-based gateway containers (`--profile readonly-review`, `--profile web-dev`, `--profile data-db`) to avoid 15–25s cold-starts, and inject the matching URL + `MCP_GATEWAY_AUTH_TOKEN` per ticket/role.
   - **Strictest:** Pass `--servers=... --tools=...` (which automatically disables experimental `dynamic-tools` / `mcp-find` / `mcp-add`).
   - Use `--interceptor` for per-call role checks and audit logging.

---

## 4. Handling Specific CLIs Inside Sandboxes

| CLI | Auth & Network Model | Recommended Sandcastle Pattern |
| :--- | :--- | :--- |
| **`gh` (GitHub)** | Needs `api.github.com` + `GH_TOKEN` | **Option 1 (Safest):** Keep `gh` on the host; run `gh pr create` after host test gates pass, and expose read-only GitHub via `docker/mcp-gateway` (`github-official`).<br>**Option 2:** Boundary egress proxy allowing only `api.github.com`, swapping `GH_TOKEN=placeholder` for a single-repo GitHub App token. |
| **`infigraph`** | **100% local** (Rust + KuzuDB/`lbug`), no API keys, no network calls | **Bake `infigraph` CLI into the Docker image** and instruct via `AGENTS.md` (avoids loading 69 MCP tool schemas). Keep `.infigraph/` **per-worktree** (avoid KuzuDB lock contention), pre-seed `.infigraph/` on host before branching, and keep it in `.gitignore`. |
| **`gws` / `gwscli`** (Google Workspace) | Broad OAuth2 (`~/.config/gws/`); note Google's shift to **`gwscli`** & **Feb 1, 2027** REST quota limits | **Never put refresh tokens or `client_secret.json` in the sandbox.** Expose scoped services (`drive,docs` read-only) via `docker/mcp-gateway` (or Google's GA Workspace MCP servers). If CLI is strictly required in-container, pass a 1-hour single-scope access token via a `*.googleapis.com` egress proxy. |
| **Google Apps Script** | `script.googleapis.com`; **no official Google MCP server yet** | Run community [`mohalmah/google-appscript-mcp-server`](https://github.com/mohalmah/google-appscript-mcp-server) or [`taylorwilsdon/google_workspace_mcp`](https://github.com/taylorwilsdon/google_workspace_mcp) behind `docker/mcp-gateway`, **or** keep `clasp push`/`deploy` on the host after sandbox tests pass. |

---

## 5. Independent CLI Execution & Role Specialization in Sandcastle

### Independent CLIs vs. Subprocess Proxy
- **Interactive local work:** Keep [`agy-toolshed-router`](../README.md) when working interactively in Claude Code and wanting `/model` switching inside a single session.
- **Unattended Sandcastle runs:** Invoke each CLI **independently** (`sandcastle.run()` selecting the CLI per ticket/stage) rather than nesting a subprocess proxy:
  - Eliminates double-harness overhead, preserves native protocol/prompt-cache fidelity, and maintains a cleaner ToS posture.
  - **With API keys in Docker:** Still pair independent CLIs with a **thin pass-through HTTP proxy** (`LiteLLM` or Envoy) at the `internal: true` network boundary so containers never hold real vendor keys and hard `max_budget` caps + unified OTel still apply.

### Role-to-CLI Mapping

| Pipeline Stage | Best-Fit CLI(s) | Why It Fits |
| :--- | :--- | :--- |
| **1. Triage / Plan / Explore** | **Gemini CLI** or **Antigravity (`agy`)** *(read-only)* | 1M+ context window + strong whole-repo synthesis (`infigraph` queries, blast radius, implementation plan) before any edits happen. |
| **2. Primary Implementation** | **Codex CLI** *(workspace-write)* | Fast Rust binary, strong on bounded tickets and TDD loops, with `reasoning_effort` (`low`/`medium`/`high`) cost tuning. |
| **3. High-Volume / Low-Cost Utility** | **OpenCode** or **Copilot CLI** | `opencode` routes routine tasks (test scaffolding, docs, lint fixes) to 75+ cheap/local models; `copilot` fits GitHub-native triage with hard `--deny-tool`. |
| **4. Adversarial Review & Escalation** | **Claude Code (`claude`)** *(read-only review; write on escalation)* | Cross-vendor diff audit catches single-model blind spots; native OTel + hard `--disallowedTools`; escalate here only when cheaper workers fail deterministic host gates. |

# CLI settings and compatibility audit

Research date: 2026-12-02; command/release checks continued into 2026-12-03 UTC.

**Verdict:** tune the effective backend and translation contract, not just the installed CLI. The Codex route uses a separately installed `raine/claude-code-proxy`, not the `codex` executable. The AGY CLI route runs another autonomous agent rather than a native inference server. These distinctions dominate which settings can improve results.[^routing][^spawn][^agy-cli]

This report is an audit and implementation proposal, not permission to change settings, upgrade binaries, activate automation, or execute live inference. No user settings, credentials, hosts files, or running gateway processes were changed.

## 1. Scope, hypothesis, and evidence

Questions:

1. Which configuration values reach Codex and AGY through this router, and who owns them?
2. Which quality, latency, context, caching, and tool-use controls can Claude Code actually exercise?
3. What changed after the AGY integration was developed?
4. How should compatibility and settings drift be audited over time?

**Working hypothesis, supported but not proven:** request translation, capability negotiation, and configuration provenance offer more useful initial work than broad CLI tuning. No task-quality or latency benchmark was performed.

Source boundary:

- Router code at `6bb60921b07790142e35c1b66ab1a102f3f215dc`; the worktree baseline differs from the starting local `main` only in `.gitignore`, not audited implementation. Inventory covered manifests, hooks, skills, docs, libraries, and tests. Feature history places initial AGY adapter/CLI bridge commits on September 10, 2026 and subsequent discovery/readiness changes through September 19.[^history]
- Official Codex schemas for installed CLI release `0.155.1` and current release `0.173.0`; these describe the Codex agent, not automatically this router's proxy.[^codex-schema-old][^codex-schema-new]
- Actual Codex proxy: installed executable reports `0.1.44`; current upstream release is `0.1.50`. Current source inspected at `f668c6184a671adbf986884e369cdc91abe835ca`; installed-release source separately inspected.[^observed][^proxy-releases][^proxy-config-old][^proxy-config]
- AGY executable reports `1.5.22`, matching the official latest release observed. The previous maintenance plan used `1.2.1` as a reference. Matching version/help output is not cryptographic proof that the installed executable came from that release.[^observed][^agy-releases][^plan]
- Current official Claude Code gateway/model documentation and Google Gemini thinking documentation. These are moving documentation, not immutable runtime compatibility attestations.[^claude-protocol][^claude-model][^gemini-thinking]

Initial gaps and disposition:

| Gap | Category | Disposition |
|---|---|---|
| Exact Codex server identity | missing-context | Resolved: downloaded proxy, not `codex` CLI. |
| Official AGY source/release channel | missing-source | Official matching CLI/release located; installed artifact provenance and repository support-policy approval remain unresolved. |
| Effective values in the running daemon | missing-data | Deliberately not collected: no environment dumps, private config reads, or authenticated probes. |
| Quality/latency benefit of proposed tuning | missing-data | Requires controlled benchmarks; no measured improvement claimed. |
| Current AGY binary's complete implementation/schema | missing-source | Public documentation/release material is available; internal implementation was not available in the examined public tree. |

## 2. The actual configuration boundary

```text
Claude Code (agent, tools, conversation and compaction)
  -> router
     -> Codex: local claude-code-proxy -> ChatGPT/Codex backend
     -> AGY CLI: new agy agent process -> provider selected by AGY
     -> AGY Gemini with selected API-key auth: Gemini REST, bypassing agy
     -> ordinary Anthropic: original request bytes passed through
```

The last two branches are important counterexamples: not every AGY request uses the CLI, and not every routed request is translated.[^routing][^agy-rest][^passthrough]

### Ownership matrix

“Managed,” “inherited,” and “not translated” are this report's analytical labels, not upstream product terminology. “Inherited” does not mean the value is currently set.

| Surface | Router actively manages | Outside explicit router management / material limitation |
|---|---|---|
| Claude connection and picker | Base-URL wiring, model discovery, aliases/pins, backend selection, context policy/sentries | Process `ANTHROPIC_BASE_URL` can shadow file wiring. Discovery/picker labels do not establish actual provider capability. Existing doctor already reports wiring/context issues; extend it rather than replacing it.[^wiring][^policy] |
| Codex proxy startup | Binary acquisition, port, process lifecycle; launch explicitly sets `PORT` | Remaining environment is spread from the parent. `CCP_*` settings can silently affect behavior; they are inherited, not curated settings in this fork.[^install][^spawn] |
| Codex request | Model resolution, selected dispatch effort, deferred-tool handling, Codex-only schema compatibility, plan-tool filtering | The proxy translates Messages requests. Global proxy effort/model/tier overrides may supersede per-request choices. `~/.codex/config.toml` is not a demonstrated settings path for these requests.[^routing][^proxy-config] |
| AGY authentication | API key / CLI / ADC selection; AGY Claude models require CLI | A selected Gemini API key sends Gemini traffic directly to REST, so CLI settings cannot tune that request. Do not remove/change credentials simply to select a tuning path.[^agy-rest][^agy-auth] |
| AGY CLI | Model, stream-JSON flags, disabled slash expansion, permission bypass, per-request process, timeout, explicit effort or selected low-effort fallback | AGY persistent settings and its internal tools/agent remain distinct. Child environment is allowlisted; arbitrary exported options will not necessarily reach it. CLI max-output/sampling/cache settings are not supplied by this bridge.[^agy-cli][^agy-env] |
| AGY Gemini REST | System/messages, native Gemini function declarations, max output, temperature, top-p, fixed effort-to-budget mapping | Does not preserve arbitrary Anthropic fields. Anthropic thinking signatures, cache markers, and other omitted fields do not acquire equivalent Gemini semantics automatically.[^agy-translate] |
| Ordinary Anthropic | Route selection and passthrough | Original bytes are deliberately preserved. Keep provider-specific transforms out of this path.[^passthrough] |

### Codex CLI settings versus proxy settings

Official Codex configuration includes `model_reasoning_effort`, `model_reasoning_summary`, `model_verbosity`, `model_context_window`, `model_auto_compact_token_limit`, `service_tier`, and provider retry/transport controls. These tune the Codex agent when it is the client. They are **not a recommended router tuning recipe** without an identified consumption path.[^codex-schema-old][^codex-schema-new]

The relevant proxy settings are instead:

| Proxy setting | Meaning / audit consequence |
|---|---|
| `CCP_CODEX_MODEL` / `codex.model` | Global upstream-model override; check before trusting the picker model. |
| `CCP_CODEX_EFFORT` / `codex.effort` | Global effort override; can defeat an intentional Claude `/effort` choice. |
| `CCP_CODEX_REASONING_SUMMARY` / `codex.reasoningSummary` | Reasoning-summary display; not synonymous with reasoning depth. |
| `CCP_CODEX_SERVICE_TIER` / `codex.serviceTier` | Service tier; `fast` maps to priority. Entitlement and potential usage/cost consequences require review. |
| `CCP_CODEX_TRANSPORT` / `codex.transport` | HTTP/WebSocket/auto selection. Installed-release source defaults to WebSocket; current source defaults to auto unless another setting selects otherwise. |
| `CCP_CODEX_PREVIOUS_RESPONSE_ID` / `codex.previousResponseId` | Optional append-only continuation; correctness depends on session isolation and safe transcript extension. |
| `CCP_CODEX_SERVER_COMPACTION` / `codex.serverCompaction` | Optional native compaction, distinct from the router sentry and Claude's auto-compaction. |
| `CCP_COMPACT_EFFORT` | Compaction effort ceiling, normally low; do not raise globally as a generic quality fix. |
| `CCP_CODEX_HEADER_TIMEOUT_MS` / `codex.headerTimeoutMs` | Header deadline, not model reasoning budget. |
| Newer `CCP_CODEX_FULL_LANE` / `codex.fullLane` | Eligible-model parallel-tool capability; do not expect installed `0.1.44` to honor this newer option. |
| Newer `CCP_CODEX_REQUEST_COMPRESSION` / `codex.requestCompression` | Optional HTTP gzip; can change implicit transport selection. Benchmark CPU/latency and test proxy/network compatibility. |

Current proxy configuration generally resolves environment before its own `config.json`, then defaults. Some invalid/empty-value behaviors vary by key; a diagnostic must reproduce each setting's real resolver rather than invent a universal precedence rule. Its config reader does not read `~/.codex/config.toml`.[^proxy-config][^proxy-config-old]

The current proxy can consult a local Codex model catalog. That is a counterexample to “the Codex installation is completely irrelevant,” but catalog discovery is not wholesale import of Codex agent configuration.[^proxy-codex][^proxy-changelog]

## 3. Highest-value performance and correctness work

### A. Make effort truthful before recommending more effort

**Source observation:** AGY's direct REST adapter maps `high` to `8192`, `medium` to `4096`, and every other string to `1024` thinking-budget tokens. Therefore `xhigh` and `max` take the same branch as `low`, not a deeper one. If effort is absent, this function sends no thinking configuration.[^agy-translate]

**Recommendation:** introduce model-capability-aware effort translation with explicit unsupported-value handling and table-driven tests. Use current Gemini thinking-level support where appropriate; do not infer that an old numeric budget is interchangeable with the provider's current model-specific reasoning levels. Google's current guidance documents levels and defaults for named models; it does not establish blanket rejection or compatibility of all old budget fields.[^gemini-thinking]

For the CLI path, caller-provided effort is passed to `--effort`; if absent, selected Gemini 3.1/3.6–3.8 model patterns receive `low`. The public CLI lists `low|medium|high|xhigh|max`, subject to model support. This is a policy choice favoring lower effort, not a neutral “use provider default” behavior.[^agy-cli][^agy-reference]

**Starting configuration proposal, not benchmark result:** keep effort per model and task. Compare `medium` with `high` on difficult coding tasks; retain low-effort operation for proven simple work. Avoid global `CCP_CODEX_EFFORT` unless deliberately enforcing a policy, because it can override the user's session choice. More effort is not a guaranteed quality improvement on every task.[^proxy-config][^claude-model]

### B. Resolve the nested-agent/tool boundary

**Source observation:** the AGY bridge renders Claude's tool schemas and tool history into prompt text. It starts AGY with automatic tool permission approval; its CLI stream transformer emits agent text and terminal usage/status, not native Anthropic `tool_use` blocks. Ordinary Claude tool execution and AGY-native tool execution are therefore not the same contract.[^agy-prompt][^agy-cli][^agy-stream]

**Recommendation:** qualify this route explicitly as a nested-agent adapter until a native, constrained tool contract exists. Test whether AGY acts locally, whether tool requests return to the owning Claude agent, and whether permission enforcement remains with the expected owner. Do not advertise it as equivalent to native tool-capable Messages inference. Permission bypass is a correctness/security boundary, not a speed optimization to propagate further.[^agy-permissions]

The installed AGY help exposes `--settings` session-only JSON overrides and `acp`; the fetched public CLI reference did not document `--settings`. This is **observed help-versus-doc divergence**, not proof that ACP is a drop-in Messages backend or that a safe all-tools-disabled setting exists. Neither `--sandbox` nor plan mode establishes inference-only operation.[^observed][^agy-reference]

### C. Upgrade the Codex proxy through compatibility gates

Installed proxy `0.1.44` predates current `0.1.50`. Release notes document, among other changes:

- `0.1.48`: eligible-model full-lane/concurrent tool support, conditional WebSocket recovery, and local model-catalog discovery.
- `0.1.49`: classifier-specific effort controls, HTTP request compression, and compaction handling changes.
- `0.1.50`: continuation-state protection from auxiliary traffic and a fix for empty turns after tool results/usage reminders.[^proxy-changelog]

**Recommendation:** qualify an exact release/artifact, test it in an isolated home, then promote with rollback. First measure default behavior; evaluate full lane, continuation and native compaction independently. In current proxy documentation, Lite execution requires sequential calls, while full lane permits parallelism without guaranteeing the model will batch calls. Automatic fallback is limited to safe pre-send failure; preserve the prohibition on replay after transmission.[^proxy-codex][^proxy-limitations]

This is a justified upgrade candidate, not a claim that upgrading has already improved this installation. The gateway currently obtains GitHub's latest release during installation rather than selecting a recorded approved version.[^install]

### D. Correct context accounting; do not merely increase advertised windows

The router's policy distinguishes measured context rows from unmeasured defaults; Codex has a `920000`-token default, and AGY has its own model windows without the Codex sentry. Current Claude gateway docs also describe a large default for unrecognized model IDs. Neither a picker `[1m]` alias nor a client override enlarges provider capacity.[^policy][^claude-protocol]

**Recommendation:** preserve existing sentry tests and doctor diagnostics; add provenance/qualification dates for model limits and test long tool-heavy sessions across aliases, model switches, and compaction. Align backend capacity, advertised capacity, and usable headroom. Set a Claude context/auto-compaction override only when a verified backend limit and installed-client support justify it. Do not impose one global threshold across ordinary Claude, Codex, and AGY.[^policy][^claude-model]

### E. Treat caching, verbosity, token limits, and transport as separate concerns

- **Caching:** ordinary Anthropic passthrough preserves bytes. Codex translation has its own session-derived `prompt_cache_key`; this does not prove equivalence with Anthropic `cache_control`. The AGY translations do not establish that equivalence either. Measure provider-reported cache reuse only where available; distinguish observed cache counts from estimates.[^passthrough][^proxy-request][^agy-translate]
- **Output limits:** current Codex proxy translator tests explicitly expect `max_output_tokens` to be absent even when an Anthropic `max_tokens` value was supplied. The AGY REST path does map `max_tokens`; the AGY CLI bridge does not supply a corresponding generation-limit flag. Do not promise uniform output-cap behavior.[^proxy-request][^agy-translate][^agy-cli]
- **Verbosity:** `model_verbosity` is a real Codex-agent setting, not a verified proxy control. Proxy `CCP_LOG_VERBOSE` controls logging, not model detail. Do not turn on traffic capture to investigate performance: it can retain complete request content, violating this router's counts-only observability boundary.[^codex-schema-new][^proxy-config][^observability]
- **Claude tool search:** it can reduce up-front schema context, but the adapter must correctly handle deferred definitions/references. This fork already has Codex-only compatibility handling; expand regression cases for new client fields rather than disabling tool search everywhere or applying Codex schema changes to ordinary Anthropic traffic.[^routing][^claude-protocol]
- **Timeouts:** the router CLI wall-clock timeout, AGY's `--print-timeout`, proxy header timeout, and stream-idle timeout are different controls. Align cancellation and failure reporting; a longer timeout is not a model-quality setting.[^agy-cli][^agy-reference][^proxy-config]

### F. Optimize AGY process lifecycle only after contract qualification

The router starts a fresh CLI process per request. AGY documents multi-turn stream-JSON input, suggesting a potential warm-session experiment, not a proven speedup here. A pool would need session/tenant/model isolation, cancellation, memory bounds, auth-change behavior, and correct conversation ownership. Do not append a full transcript repeatedly into an already stateful CLI conversation.[^agy-cli][^agy-headless]

Before pooling, test successful-result versus child-exit/EOF behavior against the trusted real CLI: fake children that exit after a result do not establish the lifecycle of a persistent stream-JSON session. No real-provider hang was reproduced in this audit. Add bounded admission/queueing as a separate design consideration; current source spawns per request rather than applying a visible request semaphore.[^agy-cli]

## 4. Drift ledger: established change versus remaining uncertainty

| Finding | Classification | Confidence / consequence |
|---|---|---|
| Installed Codex CLI `0.155.1`; current official release `0.173.0` | Confirmed executable/release difference | Very High for observed versions; not evidence that router inference is stale, because this is not the serving process. |
| Installed proxy `0.1.44`; upstream `0.1.50` | Confirmed relevant dependency drift | Very High for version difference; behavioral benefits remain conditional on qualifying the upgrade. |
| AGY `1.2.1` prior reference versus observed/current `1.5.22` | Confirmed reference-baseline drift | Very High for versions; matching latest does not prove router protocol compatibility. Preserve minimum-supported as unset until approved evidence exists. |
| AGY `--settings` in installed help but absent from fetched reference | Confirmed observed help/docs mismatch | High; snapshot both independently and do not turn undocumented behavior into policy silently. |
| REST effort `xhigh`/`max` maps to low budget | Existing deterministic mapping gap | Very High for code behavior; not dated as a newly introduced upstream regression. |
| Gemini current documentation emphasizes model-specific thinking levels | Documentation/adapter semantic divergence | High for documents and old mapping; Medium for the exact failure mode on every model without approved live conformance. |
| New Codex schema includes turn-end compaction threshold and provider capability overrides | Confirmed schema evolution between examined releases | High; relevant to standalone Codex use, not automatically this router.[^codex-schema-old][^codex-schema-new] |
| Current AGY docs/releases cover evolving streaming/timeout/context behavior | Compatibility risk, not reproduced breakage | Medium; retry/backoff already existed in `1.2.1`, so it must not be presented as wholly new in 1.5.x.[^agy-releases][^agy-changelog] |
| Fork maintenance/source monitoring | Existing planned work, not running automation in audited tree | High; existing plan/issues already cover detector, contracts, matrices, canaries and promotion. Extend that design rather than proposing it anew.[^plan][^issues] |

The initial integration was developed in September; the installed October proxy and December AGY demonstrate independently moving dependencies. This does **not** reconstruct which settings were effective on the original development machine: no historical effective-config snapshot was found or claimed.[^history][^observed]

## 5. Continuous settings audit design

This section is a proposed extension of existing maintenance work, not an implemented command or scheduled job. The existing detector issue primarily covers the Eigenwise model-gateway subtree; CLI/proxy release/schema tracking should be explicitly added to scope rather than assumed to exist.[^issues]

### A. Keep a versioned compatibility manifest

Record each separately moving component: fork/upstream gateway, Claude Code client, Codex proxy, AGY executable, and optional standalone Codex CLI. For each record:

- Approved source/release channel, exact tested version, artifact digest, source/schema/help digest where available.
- Required flags, stream event/terminal contracts, model capabilities, effort levels, context evidence, and supported transport modes.
- Each setting's owner: router-managed, request-derived, explicitly user-owned/inherited, unsupported, or intentionally not translated.
- Safe default and precedence by version; restart requirements; last contract/canary outcome.

Do not choose the AGY minimum version solely from `--version`. Existing issue #1 retains source/support-policy decisions; issue #5 already distinguishes executable availability, auth readiness, and actual protocol qualification.[^issues]

### B. Add a redacted effective-settings diagnostic

Extend existing `doctor`/status patterns, for example with a future `doctor --settings --json` interface; **that flag is a proposal, not a current command**.

For an allowlisted set of settings, report component, selected value when safe, origin, shadowed definitions, version capability, and restart requirement. Explicitly detect:

- Global proxy model/effort overrides versus requested picker/effort.
- Actual Gemini API-key versus AGY CLI route selection, without revealing credentials.
- Model-capability/context-policy mismatch and unknown/unsupported effort.
- AGY environment variables filtered by the child allowlist.
- Installed versus running executable identity/config generation, without assuming `--version` on disk identifies an already running process.

Public evidence must exclude secret values, arbitrary environment/header/config content, prompts, schemas, tool payloads, provider response content, and personal machine paths. Runtime metrics must keep the existing counts-only contract. A future local-only diagnostic may show necessary paths with explicit scope/redaction rules.[^observability]

### C. Detect source/schema/help changes without executing new artifacts

Use the existing observation/sync/contract/canary/release separation:

1. Read approved upstream metadata at a chosen cadence and on manual invocation; pin observed revisions.
2. Compare release/schema/docs/help snapshots with the last **successfully inspected** baseline. Classify added/removed keys, changed defaults/precedence, effort/model capability changes, and required event changes.
3. Keep unknown/new controls review-needed. Do not automatically expose flags or rewrite user configuration.
4. Source detection is read-only; do not execute fetched binaries or package hooks. Capture help/version only from trusted approved artifacts in an isolated qualification stage.
5. Retain machine-readable diffs and idempotency state. Failed collection/parsing must remain failed, not become a “no drift” result.

Reuse existing issue #2/#3 detector/sync design and #4–#8 contracts, matrix, canary and promotion work. Add proxy and client protocol boundaries explicitly; AGY qualification alone is insufficient.[^plan][^issues]

### D. Gate changes with fixtures, then opt-in canaries

Extend the existing AGY, schema-compatibility, wiring, context, discovery and lifecycle tests. Required cases:

- Effort: omitted, supported levels, unsupported levels, overrides, model-specific defaults, and correct upstream wire field.
- Tools: deferred-tool discovery, schema transforms only on Codex, native Gemini tool results, AGY nested-tool isolation, and permission ownership.
- Streams: actual required event shapes, optional unknown fields, unsuccessful/missing terminal result, partial UTF-8, disconnect, silent stream, cancellation, timeout, EOF/process-exit behavior, and concurrency isolation.
- Context/cache: long multi-turn sessions, compaction and model switches, continuation ownership, provider cache usage versus estimates, byte-identical Anthropic passthrough.
- Settings: every supported origin/precedence, filtered AGY variables, stale daemon environment, API-key route switch, safe redaction, and compatibility classification.

Fake executables are valuable adapter tests, not proof a released AGY binary satisfies the contract. Keep ordinary CI credential-free. Any live provider canary needs separate authorization, bounded budgets, isolated homes and explicit promotion/rollback gates; detection must not inherit provider credentials.[^issues]

### E. Benchmark quality and latency separately

Proposed experiment, not empirical statistics: choose a small fixed set of representative coding tasks; randomize/repeat runs and score outputs against correctness/tests and tool-use completion. Freeze repository, model, route, client/proxy/AGY versions, prompt, tool set and timeout.

Change one axis at a time: effort; then proxy version; then full lane; then continuation/compaction; then any AGY lifecycle experiment. Record task success, time to first token, total completion time, input/output/reasoning/cache counts when reported, retries, truncation and tool failures. Do not estimate cache savings from the mere presence of cache markers, or compare an API-key route with CLI quota traffic as if authentication were the only difference.

## 6. Adoption order

1. **Correctness first:** make effective route/model/effort observable; fix/test REST effort semantics and qualify AGY tool/lifecycle boundaries.
2. **Dependency qualification:** test exact proxy `0.1.50` and actual AGY `1.5.22`; refresh old reference evidence without inventing a supported minimum.
3. **Controlled tuning:** per-model effort experiments, safe context headroom, then optional proxy full lane/continuation/compaction/compression.
4. **Maintenance:** extend existing policy/detector/contract work with the compatibility manifest and redacted settings provenance. Do not edit global Codex/AGY settings simply to make the router appear configured.

These are implementation priorities, not a claim that the roadmap's unresolved HUMAN decisions have been approved.

## 7. Confidence and verification

| Major claim | Confidence | Basis / counterexample |
|---|---|---|
| Codex CLI config is not the demonstrated control surface for this route | Very High | Local startup/forwarding and actual proxy config; local Codex catalog can still influence discovery. |
| Proxy settings are inherited rather than explicitly managed | Very High | Process launch environment; effective running values were not collected. |
| AGY CLI and REST paths have different semantics | Very High | Auth selection, argv, translators; Gemini API key is the CLI-bypass counterexample. |
| Current REST effort mapping collapses higher labels | Very High | Exact deterministic mapping; provider response quality not measured. |
| Installed dependency/reference drift exists | Very High | Local version/help and official release metadata; installed artifact authenticity and running-process identity remain unqualified. |
| Proxy upgrade and per-model tuning could improve results | Medium | Documented fixes/capabilities; no local quality/latency benchmark. |
| Warm AGY sessions could improve latency | Low | Architectural opportunity/documented workflow, not measured or proven safe for this adapter. |
| Proposed audit fits existing architecture | High | Existing doctor/settings/test/observability patterns and maintenance issues; not implemented. |

Verification performed: primary-source cross-checks, installed executable version/help probes, immutable release/schema comparisons, local feature-history review, and isolated fixture execution. **114 tests passed, zero failed**, using `node --test --test-concurrency=2 test/agy-backend.test.js test/agy-e2e.test.js test/context-window.test.js test/tool-schema-compat.test.js test/wiring-mode.test.js` on Node `26.14.0`. These are adapter/fake-provider fixtures, not real AGY protocol qualification, live canaries, or the full suite.[^validation] The initial fixture attempt failed because the fresh worktree lacked `ajv/dist/2020.js`; locked dependencies were then installed with `npm ci --ignore-scripts`. Installation reported one moderate dependency advisory; no dependency versions or lockfile were changed, and advisory remediation is outside this audit.

### Source lineage

- This fork derives from `Eigenwise/eigenwise-toolshed/plugins/model-gateway`; its README/skills and implementation are not independent corroborating projects.[^plan]
- Proxy configuration docs, changelog and Rust source share the same upstream; agreement is internal consistency, not independent performance evidence.
- Codex docs/JSON schemas share OpenAI provenance. Context7 is a retrieval/indexing aid, not an independent authority; primary URLs are cited below.
- AGY docs/releases share vendor provenance; the public distribution does not by itself prove the installed file's origin.
- Claude gateway documentation describes client behavior; Google Gemini documentation describes provider capabilities. Neither certifies this router's translations.

### Completion checklist and limitations

- [x] Reported versions/dates/numeric mappings trace to primary metadata, source or explicitly identified local commands.
- [x] Broad claims were checked for counterexamples: API-key bypass, ordinary Anthropic passthrough, Codex catalog use, model-dependent effort and old AGY retry support are documented above.
- [x] Recommendations were compared with existing implementation, fixtures and planned issues; proposals are labeled.
- [x] Source lineage and non-independence are explicit.
- [x] Major claims carry confidence levels; citations use footnotes.
- [ ] Full real-binary stream/tool conformance, historical-version qualification, and performance benchmarks were not run.
- [ ] Complete running-daemon settings provenance and installed AGY artifact authenticity were not inspected.
- [ ] An exhaustive traversal of every navigation/external link in vendor documentation was not attempted; relevant settings, provider, headless, permissions, release and gateway pages were followed. Public AGY internal implementation/schema remains unavailable in the examined material.

## Sources

[^validation]: Fresh isolated worktree run on 2026-12-03 UTC, Node `26.14.0`: the five-file command in §7 completed with `tests 114`, `pass 114`, `fail 0`, `cancelled 0`, `skipped 0`, exit code `0`. Initial dependency-missing run exited `1` with `Cannot find module 'ajv/dist/2020.js'`. `npm ci --ignore-scripts` installed the unchanged lockfile before the successful rerun. This is locally observed execution evidence, not an upstream assertion; the fixture output is not a provider benchmark.
[^observed]: Local read-only audit commands: `codex --version` -> `codex-cli 0.155.1`; `agy --version` -> `1.5.22`; installed gateway proxy `--version` -> `claude-code-proxy 0.1.44`; `claude --version` -> `2.1.330`. `agy --help` advertises `--settings` session-only JSON, `--effort low|medium|high|xhigh|max`, streaming formats, `--print-timeout`, permission bypass, sandbox and ACP. These identify on-disk executables, not running processes or cryptographic artifact provenance. Observations were collected December 2–3, 2026.
[^history]: Local `git log --reverse --date=short --format='%h %ad %s' -- lib/agy-backend.js lib/request-worker.js lib/runtime.js`: initial adapter [`6c4dc94`](https://github.com/wryenmeek/agy-toolshed-router/commit/6c4dc94), CLI bridge [`4ffde41`](https://github.com/wryenmeek/agy-toolshed-router/commit/4ffde41), latest audited readiness/catalog change [`842117b`](https://github.com/wryenmeek/agy-toolshed-router/commit/842117b). Audited baseline: [`6bb6092`](https://github.com/wryenmeek/agy-toolshed-router/commit/6bb60921b07790142e35c1b66ab1a102f3f215dc).
[^routing]: Router [`lib/request-worker.js:2321–2403`](../../lib/request-worker.js#L2321-L2403); actual Codex proxy target at lines 2400–2403. Proxy identity: [`lib/runtime.js:18–29`](../../lib/runtime.js#L18-L29).
[^install]: [`lib/commands.js:667–706`](../../lib/commands.js#L667-L706): latest-release lookup, platform asset, optional checksum verification; upstream repository constant at line 89.
[^spawn]: [`lib/process-supervision.js:717–721`](../../lib/process-supervision.js#L717-L721): proxy `serve --no-monitor`, `env: { ...process.env, PORT: String(port) }`.
[^wiring]: [`lib/settings-wiring.js:39–54`](../../lib/settings-wiring.js#L39-L54); auto-compaction readout at [`lib/commands.js:1246–1260`](../../lib/commands.js#L1246-L1260). Existing focused coverage: `test/wiring-mode.test.js`, `test/context-window.test.js`.
[^policy]: [`lib/runtime.js:52–153`](../../lib/runtime.js#L52-L153), `MODEL_WINDOW_POLICY`; [`test/context-window.test.js`](../../test/context-window.test.js). Policy metadata distinguishes measured/unmeasured rows; configured window is not a provider guarantee.
[^agy-auth]: [`lib/agy-backend.js:48–134`](../../lib/agy-backend.js#L48-L134), child environment and auth-selection logic.
[^agy-env]: [`lib/agy-backend.js:48–55`](../../lib/agy-backend.js#L48-L55), explicit child environment allowlist.
[^agy-rest]: [`lib/request-worker.js:1878–1909`](../../lib/request-worker.js#L1878-L1909), CLI-only Claude handling and direct Gemini API-key route.
[^agy-translate]: [`lib/agy-backend.js:181–284`](../../lib/agy-backend.js#L181-L284); exact effort mapping at lines 271–276 in `translateRequest`.
[^agy-cli]: [`lib/request-worker.js:1988–2194`](../../lib/request-worker.js#L1988-L2194), argv, per-request spawn, timeout, stream/result handling and stdin write.
[^agy-prompt]: [`lib/agy-backend.js:452–503`](../../lib/agy-backend.js#L452-L503), textual prompt construction.
[^agy-stream]: [`lib/agy-backend.js:505–603`](../../lib/agy-backend.js#L505-L603), CLI-to-Anthropic text/status stream conversion.
[^passthrough]: [`lib/request-worker.js:2254–2255`](../../lib/request-worker.js#L2254-L2255) and [line 2498](../../lib/request-worker.js#L2498); `test/context-window.test.js` includes byte-identical ordinary Claude passthrough.
[^codex-schema-old]: OpenAI Codex `0.155.1` schema at immutable commit [`be2951e`](https://github.com/openai/codex/blob/be2951ea34f0d295ed0becf97079f92fa5f6950e/codex-rs/core/config.schema.json). [Release](https://github.com/openai/codex/releases/tag/rust-v0.155.1), published 2026-09-18T20:03:04Z.
[^codex-schema-new]: OpenAI Codex `0.173.0` schema at immutable commit [`fcff6f6`](https://github.com/openai/codex/blob/fcff6f6317b59220fa4a928b10c8f75cc706960d/codex-rs/core/config.schema.json). [Release](https://github.com/openai/codex/releases/tag/rust-v0.173.0), published 2026-12-02T02:16:28Z. Current [configuration reference](https://learn.chatgpt.com/docs/config-file/config-reference) is moving documentation; stable release schemas were compared separately.
[^proxy-releases]: Proxy releases [`0.1.44`](https://github.com/raine/claude-code-proxy/releases/tag/v0.1.44), published 2026-10-07T05:48:02Z; [`0.1.50`](https://github.com/raine/claude-code-proxy/releases/tag/v0.1.50), published 2026-11-28T11:32:09Z. Release metadata verified through GitHub API.
[^proxy-config-old]: Installed-release proxy [`src/config.rs` at `4b5c058`](https://github.com/raine/claude-code-proxy/blob/4b5c058a3c900031d2b2e094a265a5ade7acad3a/src/config.rs).
[^proxy-config]: Current proxy [configuration documentation](https://github.com/raine/claude-code-proxy/blob/f668c6184a671adbf986884e369cdc91abe835ca/docs/src/content/docs/reference/configuration.md) and [`src/config.rs`](https://github.com/raine/claude-code-proxy/blob/f668c6184a671adbf986884e369cdc91abe835ca/src/config.rs). The latter supplies the `fullLane` implementation and config-reading evidence.
[^proxy-codex]: Current proxy [Codex provider documentation](https://github.com/raine/claude-code-proxy/blob/f668c6184a671adbf986884e369cdc91abe835ca/docs/src/content/docs/providers/codex.md).
[^proxy-limitations]: Current proxy [compatibility and limitations](https://github.com/raine/claude-code-proxy/blob/f668c6184a671adbf986884e369cdc91abe835ca/docs/src/content/docs/reference/compatibility-and-limitations.md).
[^proxy-request]: Current proxy [`src/providers/codex/translate/request.rs`](https://github.com/raine/claude-code-proxy/blob/f668c6184a671adbf986884e369cdc91abe835ca/src/providers/codex/translate/request.rs): session `prompt_cache_key`, Lite parallel-tool handling, reasoning overrides, and test asserting absent `max_output_tokens`. Current-source observations are not automatically installed `0.1.44` guarantees.
[^proxy-changelog]: Proxy [immutable changelog](https://github.com/raine/claude-code-proxy/blob/f668c6184a671adbf986884e369cdc91abe835ca/CHANGELOG.md), particularly `0.1.48`, `0.1.49`, and `0.1.50`. Release notes are upstream assertions, not local benchmark results.
[^agy-releases]: Official AGY releases [`1.2.1`](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.2.1), published 2026-09-11T06:46:48Z; [`1.5.22`](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.22), published 2026-12-02T07:05:10Z. Latest-release endpoint: <https://api.github.com/repos/google-antigravity/antigravity-cli/releases/latest>.
[^agy-changelog]: AGY [changelog at release commit `6411ea2`](https://github.com/google-antigravity/antigravity-cli/blob/6411ea2715d4eeda5fe47a8624e28eb8434c7d20/CHANGELOG.md); historical [`1.2.1` commit](https://github.com/google-antigravity/antigravity-cli/commit/e4afe6b6f3aa115b1ba31e26db6508a23b5e42e5).
[^agy-reference]: Official [AGY CLI reference](https://antigravity.google/docs/cli/reference), [CLI use/settings guidance](https://antigravity.google/docs/cli/using), and [settings](https://antigravity.google/docs/settings). Current docs identify `~/.gemini/antigravity-cli/settings.json`; flags override persistent settings, but a complete environment/file hierarchy was not established.
[^agy-headless]: Official [headless mode](https://antigravity.google/docs/cli/headless/): NDJSON input, required paired stream formats, event types and print-mode behavior.
[^agy-permissions]: Official [CLI permissions](https://antigravity.google/docs/cli-permissions) and [reference](https://antigravity.google/docs/cli/reference): permission bypass automatically approves tools; sandboxing/planning is not documented as removing all tools.
[^claude-protocol]: Official [Claude Code gateway compatibility guide](https://code.claude.com/docs/en/llm-gateway-protocol), especially settings for unrecognized model IDs, format mismatch, thinking/effort, cache markers and retry without tool search. Describes client contracts, not proof of adapter conformance.
[^claude-model]: Official [model configuration](https://code.claude.com/docs/en/model-config), [settings precedence](https://code.claude.com/docs/en/settings#settings-precedence), and [MCP tool search](https://code.claude.com/docs/en/mcp#configure-tool-search). Effort, context and compaction controls are client/version/model-dependent; provider support must be tested.
[^gemini-thinking]: Official [Gemini thinking guide](https://aistudio.google.com/docs/thinking), redirected from `ai.google.dev/gemini-api/docs/thinking`. Documents model-specific `thinking_level` values/defaults, including Gemini 3.1 Pro and 3.6 Flash, and warns that undersized output caps can truncate thinking/output.
[^observability]: Existing [usage observability contract](../usage-observability.md): counts only, prohibited payload/credential retention, provider usage versus estimates.
[^plan]: Existing [upstream compatibility plan](../../plan.md), especially lines 13–29, 70–150 and compatibility/qualification sections. Plans are not implementation or version-support evidence.
[^issues]: Existing open maintenance issues [#1](https://github.com/wryenmeek/agy-toolshed-router/issues/1), [#2](https://github.com/wryenmeek/agy-toolshed-router/issues/2), [#3](https://github.com/wryenmeek/agy-toolshed-router/issues/3), [#4](https://github.com/wryenmeek/agy-toolshed-router/issues/4), [#5](https://github.com/wryenmeek/agy-toolshed-router/issues/5), [#6](https://github.com/wryenmeek/agy-toolshed-router/issues/6), [#7](https://github.com/wryenmeek/agy-toolshed-router/issues/7), [#8](https://github.com/wryenmeek/agy-toolshed-router/issues/8). Current issue #2/#5 canonical acceptance was inspected; it remains proposed work with human policy gates, not newly granted authorization.

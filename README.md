# Model Gateway

Model Gateway adds ChatGPT/Codex, Grok, and Antigravity (AGY) Gemini and Claude models to Claude Code. Claude Code v2.1.129+ can show gateway models in its `/model` picker. It keeps normal Claude models on Anthropic and routes only selected gateway models through subscription or CLI auth.

[Ownership and AGY support policy](docs/ownership-policy.md) · [Upstream setup guide](https://eigenwise.github.io/eigenwise-toolshed/getting-started/model-gateway/) · [Upstream generated reference](https://eigenwise.github.io/eigenwise-toolshed/reference/model-gateway/) · [Upstream marketplace](https://github.com/Eigenwise/eigenwise-toolshed)

## Distribution status

This repository is the canonical replacement for the upstream Model Gateway, not a side-by-side distribution. Do not install the upstream marketplace copy concurrently: both share plugin identity and runtime resources. The upstream setup guide, reference, and marketplace links above describe the original upstream distribution and are retained for provenance; they do not install this fork.

A fork-specific marketplace publication and installation/update migration path are not delivered yet. Until that distribution path is documented, this repository does not provide a supported Claude Code install command for the replacement. Existing installs should not infer migration or update behavior from the replacement policy. See the [ownership and AGY support policy](docs/ownership-policy.md) for the adopted identity and runtime boundaries.

**New users: stop here.** Public/new-user setup cannot begin until a fork-specific installation path is documented. The setup instructions below apply only to an existing fork installation or a local clone (e.g., via `--plugin-dir`); confirm `lib/agy-backend.js` is present (and that it is not the upstream marketplace copy).

For that existing or local-clone installation, reload the plugin, then start the Model Gateway skill:

> Set up Model Gateway for me.

The skill runs `setup`, an automated onboarding wizard that audits prerequisites (Node.js >= 22.5.0, Antigravity AGY / Gemini API key, Codex proxy, Grok CLI, port availability on 18764/18765, and shadowed environment variables), interactively prompts for configuration scope (`project-local` [Recommended] vs `user-global`), verifies and starts background gateway processes, and confirms wiring. If setup asks for login, complete the browser sign-in, then let Claude run `setup` again. Non-interactive CLI runs can specify `--scope project|user` and `--yes` (e.g. `node "${CLAUDE_PLUGIN_ROOT}/bin/model-gateway.js" setup --scope project --yes`). The bundled `env --write-user` command enables machine-wide wiring, while `env --write-project` wires one project.

After the project wiring is confirmed, fully restart the Claude Code process for that same project. A plugin reload alone does not reload the model picker or settings from the new process. Select a gateway model only after that restart.

A process `ANTHROPIC_BASE_URL` has precedence over project and user settings. If `doctor` or SessionStart says it shadows a wired settings file, it bypasses Model Gateway. If you control the Claude Code CLI launch, correct or unset that value, then restart. If the host replaces it, use the supported Claude Code CLI on the wired project instead. Model Gateway does not support Desktop routing under forced overrides on Windows or macOS, and settings, parent, or User-scope edits cannot be promised to win.

## Use a model

In Claude Code v2.1.129+, open `/model` and choose a row labeled `From gateway`. Claude Code only refetches gateway discovery
with an API-key credential. Model Gateway writes its discovery cache for OAuth subscriptions, and
new rows appear after a full Claude Code restart. `/reload-plugins` does not reload the picker cache.

- `lib/runtime.js`'s `MODEL_WINDOW_POLICY` is the authority for every gateway picker row. GPT-5.6 Sol, Terra, Luna, and GPT-6 Astra are measured at 920,012 accepted and 935,012 refused on 2026-09-05, so the gateway advertises 920k. Other Codex proxy rows use the table's explicit unmeasured 920k default until measured.
- AGY discovery runs `agy models` at worker startup. Valid `gemini-*`, `gpt-oss-*`, and `claude-*` rows are advertised dynamically; fallback order is the CLI result, `~/.gemini/antigravity-cli/cache/models_cache.json`, then built-in defaults. The default timeout is 10 seconds and can be changed with `CODEX_GATEWAY_AGY_MODELS_TIMEOUT_MS`; `CODEX_GATEWAY_AGY_HOME` changes the AGY home. Dynamic rows refresh `gateway-models.json`, so restart the affected Claude Code process (plugin reload does not reload picker rows). Successful auth refresh via `login`/`setup` normally needs no restart unless settings, discovery cache, plugin files, or model rows changed. The picker is not limited to the historical fixed models. Discovered Claude ids use `claude-agy-claude-<model>[1m]`; the namespace and suffix are removed before forwarding to AGY. AGY Claude models require the installed/authenticated `agy` CLI. `GEMINI_API_KEY` supports AGY Gemini/API models, not AGY Claude quota models. CLI failures surface as errors rather than successful empty completions. AGY CLI requests default to a one-hour wall-clock timeout (`CODEX_GATEWAY_AGY_TIMEOUT_MS`, capped at one hour); timeout responses are HTTP 504 and the child receives SIGTERM followed by bounded SIGKILL escalation. Discovery output is bounded (default 256 KiB; `CODEX_GATEWAY_AGY_DISCOVERY_OUTPUT_LIMIT`, capped at 1 MiB). The executable is resolved through PATH or an absolute `CODEX_GATEWAY_AGY_BIN`, canonicalized, and must be a regular executable not group/world writable on Unix. The child receives only supported AGY/auth/config environment variables.
- `ensure`, `status`, and `doctor` report AGY authentication readiness. Gemini/API rows can be ready with `GEMINI_API_KEY`; any catalog containing AGY Claude quota rows requires a successful non-interactive `agy models` probe and an authenticated AGY CLI. Catalog refreshes and subset merges recompute AGY readiness for the rows that remain, so stale provider status does not survive a partial model response.
- A gateway row above Claude Code's 200k unknown-model window gets a `[1m]` picker alias. That alias gives Claude Code a 1M client window, but a lower explicit `autoCompactWindow` still wins. The optional `325000` setting is a cap, and with that cap the client compacts around `292000`. The alias is removed before forwarding to Codex, Grok, or AGY, and it does not promise a 1M backend input limit. Use `/context` to inspect the selected model and effective cap.
- Claude models keep using Anthropic normally.

Codex rejects some JSON Schema regex Unicode property escapes such as `\p{Cc}` and `\P{Cf}`. After a deferred tool resolves, Model Gateway applies a narrow Codex-only compatibility copy. It accepts a missing dialect or Draft 2020-12 and only a `pattern` reached through `properties`, compatible `patternProperties` values, `additionalProperties`, `items`, `prefixItems`, `allOf`, `anyOf`, `dependentSchemas`, `propertyNames`, or `unevaluatedProperties`/`unevaluatedItems`. The pattern must place each real property atom as a standalone member of a negated character class, without ranges, set syntax, captures, backreferences, or a negative regex context. It removes only those atoms and leaves every other pattern byte unchanged. Other affected shapes get a local 400 that names the tool, JSON Pointer, and reason code before anything is forwarded or rerouted. This changes Codex's provider hint only. Claude Code keeps the original schema and validation, and Anthropic requests remain byte-identical.

That’s it for daily use. The plugin keeps the gateway running: its shim supervisor checks the proxy's `/v1/models` endpoint, confirms a failed probe through a fresh connection before recovering an unavailable proxy with bounded backoff, and leaves a healthy proxy alone. A newer Model Gateway cache version replaces an older sibling version from the same marketplace and plugin name. An older session left open through an update leaves a newer shim running and tells you to reload plugins or restart Claude Code. A different marketplace, plugin name, or non-cache install stays foreign and is never stopped. Sidequest can select gateway models automatically when both plugins are installed.

On Windows, startup uses WMI to launch the supervisor outside the calling terminal or hook's process tree and Job Object. Closing or timing out that caller therefore leaves the shared gateway running. Startup preserves the caller's environment, hides the launcher window, and reports a launch failure instead of falling back to a process that can be killed with the hook.

SessionStart stops waiting after 12 seconds, well inside its 30-second hook budget. The supervisor keeps starting in the background, and Claude tells you to retry a Codex model in a few seconds if it is not ready yet.

The shim supervisor admits a request only when it carries no `Origin` header (any value, including an empty one or `null`) and its `Host` names the listener that accepted it: `127.0.0.1:<port>` or `localhost:<port>` on the main listener (18764 by default), and additionally `api.anthropic.com` on the RC-compatibility listener when that mode is on. Claude Code, `ensure`, `doctor` and the other gateway commands already send requests that pass. Anything else gets HTTP 403 with `connection: close` and `x-should-retry: false` before the supervisor reads the body, chooses a route, contacts the worker, restarts it or runs an RC-control action. RC control keeps its own stricter checks after this gate. This blocks browser pages and DNS-rebinding style requests; it does not cover the separate proxy port, the worker's internal socket or pipe, or other programs running as your user. The check lives in the serving supervisor, so after updating the plugin let `ensure` (or SessionStart) replace the older supervisor through the normal ownership-checked path; a worker-only restart or auth refresh does not apply it.

The supervisor also bounds what it buffers per request. A relayed request body may be at most 64 MiB (exactly 64 MiB is accepted), counted from the bytes actually received whether the client sends `Content-Length` or chunked data. `POST /restart` and RC-control bodies may be at most 64 KiB. A larger upload is never forwarded or acted on: the supervisor stops keeping it, answers HTTP 413 with `content-length: 0`, `connection: close` and `x-should-retry: false`, discards further bytes for at most 250 ms so the client can read that answer, then closes a client that is still sending. An upload that aborts or fails dispatches nothing and leaves the supervisor running. These are per-request byte limits, separate from model token-context limits (which have their own 413 errors), and they are not a cap on total gateway memory. Like admission, they apply once `ensure` or SessionStart has replaced an older serving supervisor.

If a provider, the Codex proxy or the worker cuts a response off part-way, the gateway passes that interruption on instead of leaving Claude Code waiting. A response whose status line was already sent (for example a streaming reply) is closed early: the text already delivered stays, and no successful ending is invented, so Claude Code reports an interrupted response. A response the gateway was still buffering (for example a Grok JSON or error reply, or the shim health check) is answered with a complete HTTP 502 `api_error` instead. The gateway does not replay an interrupted inference request on its own; Codex compaction keeps its existing bounded retry.

## Local gateway records

The shim writes request-route metadata to `~/.claude/model-gateway/logs/request-routes.jsonl` by default. Each JSONL record contains the time, backend, model, request path, and, when available, route, effort, session, agent, parent-agent, dispatch-marker length, and session-source fields. It does not write request bodies, prompts, messages, tools, authentication, or arbitrary headers. Set `CODEX_GATEWAY_REQUEST_LOG=0` before the shim starts, then restart the shim through the normal setup or ensure path, to disable this route log. The setting is read by the shim process at startup, not by `/reload-plugins` in an already-running process. The path can be changed with `CODEX_GATEWAY_REQUEST_LOG_PATH`.

For each session, usage observability also keeps a small high-water file under `~/.claude/model-gateway/request-body/`. The filename is derived from the session id. The JSON contains only the largest forwarded request-body byte count seen for that session and its observation time. It does not contain the request body. The gateway does not promise a retention period for either record; manage or delete local files according to your own policy.

When the gateway disappears or restarts, ask Claude to run `doctor`. It names the lifecycle evidence at `~/.claude/model-gateway/logs/lifecycle.jsonl` and distinguishes an observed supervisor, worker, or proxy exit from no exit evidence. The bounded records identify PIDs, orderly setup/stop/restart requests, signals, and recovery outcomes. A force-killed supervisor or OS termination can leave no final record, so a missing exit entry does not prove an orderly shutdown.

Doctor also prints a model-window table for Codex, Grok, and native Claude pins: backend and picker ids,
backend and advertised windows, Claude Code's client window and compaction point, sentry mode and trigger,
and the measurement date. It compares the live shim ids with the installed policy when those ids are
available, but a `PASS` does not prove that every supported model is present. In particular, an older
claude-code-proxy can omit GPT-6 Astra while the check still passes. If Astra is missing from `/model`,
check the installed and serving proxy version, then rerun setup and fully restart Claude Code. Astra
requires claude-code-proxy 0.1.36 or newer; 0.1.35 does not include its backend allowlist. Setup
fetches the latest GitHub release. Do not use `models.json` to work around a missing backend allowlist.
Setup and the gateway's internal HTTP checks follow redirects relative to the URL that issued them.
An `Authorization` header is forwarded only while every hop stays on the original scheme, host and
port; after the first origin change it is dropped for the rest of that redirect chain. Setup sends no
GitHub token today, so this is a guardrail, not a fix for a known leak. A malformed redirect target
fails the request instead of stopping the caller.
A `FAIL` naming missing or extra ids means the running shim is stale even if its version matches. Have
Claude restart it through the normal `ensure` or `setup` path, then restart Claude Code sessions so the
picker re-discovers the rows.

Running this plugin's test suite uses its own gateway home and never touches the installed gateway. If Codex sessions dropped while you tested in an earlier version, that was a supervisor cleanup bug fixed in this version. Cleanup kills recorded PIDs only when the live command still identifies this install and the record matches its command or start time. A stale record is deleted without stopping its reused PID; `doctor` reports `stale pid file guardian: PID <pid> is now <command>` so you can see why. Proxy recovery treats the shared proxy binary differently: it stops a listener only when the live process tree proves that proxy descends from the recovering supervisor. A matching shared binary alone never proves ownership. Startup, recovery, restart, and drain bound each ownership probe with `CODEX_GATEWAY_PROBE_TIMEOUT_MS` (2 seconds by default). When ownership cannot be confirmed, they leave that listener alone and startup records `owner-unknown`; a confirmed foreign owner is refused too. Recovery keeps the listener for its next tick. A failed `/v1/models` check gets one fresh-connection confirmation before recovery can stop an owned listener, so a healthy confirmation resets recovery without a restart. The supervisor owns those probe children too: it kills their tree and waits for them to close before shutdown, so they cannot hold a fixture home open.

## Claude model pins

Pins follow the installed Claude CLI's resolved alias. Pin detection runs an isolated local probe that disables Claude Code's nonessential network traffic while preserving proxy observation and bypassing the local endpoint. If one alias probe misses, that alias uses its shipped known-good pin and is marked stale so the next refresh probes it again automatically.

Already-wired projects need `model-gateway env --write-project` (or update-toolshed), then a new Claude Code session, to pick up a changed pin.

## If something stops working

Tell Claude what happened, for example:

> My gateway models disappeared from `/model`. Diagnose and fix it.

> Codex models fail, but Claude models still work. Repair Model Gateway.

Claude checks authentication, local processes, ports, model discovery, updates, and settings precedence through the bundled skill. You don’t need to run the gateway’s internal commands yourself.

Authentication recovery and picker recovery have different boundaries. If auth is missing, complete `login` and let Claude run `setup` again; the already-running proxy can use the refreshed credential without killing the current Claude Code process. If settings, discovery cache, plugin files, or model rows changed, fully restart the Claude Code process for the affected project. `/reload-plugins` alone does not refresh the picker.

## Remote Control

Remote Control gives each project two choices.

### Use RC-compatibility mode

RC-compatibility keeps Model Gateway routed for the project. It maps `api.anthropic.com` to loopback in the hosts file and needs the gateway shim to bind port 80. Gateway rows disappear from `/model`, but only in RC-compatibility mode, explicit gateway ids such as `/model claude-gpt-5.6-terra[1m]` still work.

Ask Claude to enable, disable, or diagnose RC-compatibility. Its read-only diagnosis checks port 80 before any hosts-file change. If another process already holds the port, RC-compatibility cannot start until that process releases it. Docker Desktop is a common holder and is named in the refusal. Enabling also refuses before any backup, hosts write, gateway startup, or reconciliation when effective process `ANTHROPIC_BASE_URL` is HTTPS `api.anthropic.com` (including port 443): the loopback mapping would route TLS traffic to an unsupported endpoint. If you control the Claude Code CLI launch, correct or unset that value, then restart. If the host replaces it, use the supported Claude Code CLI on the wired project instead. Desktop routing is unsupported under forced overrides on Windows and macOS, and settings, parent, or User-scope edits cannot be promised to win. Disabling stays available.

### Turn the gateway off for this project

To get Remote Control without RC-compatibility, remove only `ANTHROPIC_BASE_URL` from the `env` object in that project's `.claude/settings.local.json`. Keep every other gateway setting, then restart Claude Code. The project talks to `api.anthropic.com` directly and Remote Control becomes available.

That project has no gateway models after the restart: gateway rows disappear from `/model` and typed gateway ids do not work either. A process-exported `ANTHROPIC_BASE_URL` still wins over the file edit. If you control the Claude Code CLI launch, correct or unset that value, then restart. If the host replaces it, use the supported Claude Code CLI on the wired project instead. Desktop routing is unsupported under forced overrides on Windows and macOS, and settings, parent, or User-scope edits cannot be promised to win.

## Support

The upstream project's support links are [Ko-fi](https://ko-fi.com/eigenwise) and [GitHub Sponsors](https://github.com/sponsors/Eigenwise); contributions there support Eigenwise, not this fork.

## License

MIT

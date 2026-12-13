# Google Guidance: Gemini Model-Effort Matching & Context Cache Optimization

*Primary-source research note for `agy-toolshed-router`, grounded in Google's official Gemini API documentation ([Thinking](https://ai.google.dev/gemini-api/docs/thinking), [Context Caching](https://ai.google.dev/gemini-api/docs/caching), [Models](https://ai.google.dev/gemini-api/docs/models)), [Antigravity Docs](https://antigravity.google/docs/getting-started), and local `agy` `1.5.27` / `lib/` inspection.*

---

## 1. Matching Tasks to Gemini Model & Effort Levels

Per Google's [Gemini Thinking documentation](https://ai.google.dev/gemini-api/docs/thinking) and [Models documentation](https://ai.google.dev/gemini-api/docs/models), thinking/reasoning tokens count toward `max_output_tokens` and billing. Google recommends evaluating prompts across tiers and selecting the **lowest thinking level that consistently meets your quality bar**.

### Task-to-Effort Matrix

| Task Complexity | Recommended Effort / Thinking Level | Example Workloads | Guidance & Risks |
| :--- | :--- | :--- | :--- |
| **Trivial / Deterministic** | `none` or `minimal` / `low` | Fact retrieval, extraction, classification, JSON reformatting, simple status checks | Minimizes latency and thinking-token overhead; avoid `high`/`xhigh` which can overthink simple formatting tasks. |
| **Moderate / Everyday** | `low` or `medium` (default) | Summarization, concept comparison, general coding edits, single-file reviews | Balances contextual reasoning with controlled output-token spend. |
| **Complex / Multi-Step** | `high` | Architectural planning, hard debugging, complex mathematics, multi-file agentic workflows | Allocates deep internal reasoning to verify edge cases and logic before emitting output. |
| **Extreme Edge Cases** | `xhigh` *(only where `high` falls short)* | Hardest competitive math/logic or deep multi-step planning | Highest latency and token burn; can hit `max_output_tokens` truncation if the output ceiling is too tight. |

### Model Family Selection (`agy 1.5.27` + Gemini API)
- **High-Throughput / Cost-Sensitive:** `gemini-4-hydrogen-{low,medium,high,xhigh}` (or Gemini Flash variants) — optimized for speed, high-volume background runs, and chat/classification.
- **Deep Reasoning / Heavy Coding:** `gemini-4-carbon-{low,medium,high}` and `gemini-4-neon-{low,medium,high,xhigh}` — tailored for deliberate multi-step planning, code generation, and complex analysis.
- **Orchestrator Variants:** `gemini-pro-orchestrator`, `gemini-pro-orchestrator-neon`, `gemini-pro-orchestrator-argon` — unsuffixed in `agy models`, so effort must be passed explicitly via `--effort`.

### Key Implementation Guardrails
1. **Remember `max_output_tokens` covers both thinking + visible output:** Ensure `max_output_tokens` leaves headroom for internal reasoning when using `high` or `xhigh` ([Thinking docs](https://ai.google.dev/gemini-api/docs/thinking)).
2. **Router vs. CLI effort mapping:**
   - On `agy` CLI (`1.5.27`), effort-suffixed models (`gemini-4-*-{low,medium,high,xhigh}`, `claude-*-5-5-{low,medium,high}`) already encode effort in the model ID; unsuffixed models (`gemini-pro-orchestrator*`) need `--effort low` defaulted in `lib/request-worker.js` when `output_config.effort` is unset.
   - On the Gemini REST path (`lib/agy-backend.js`), `effort` maps to `thinkingBudget` (`high` → `8192`, `medium` → `4096`, else `1024`).

---

## 2. Maximizing Gemini Context Cache Efficiency

Per Google's [Context Caching documentation](https://ai.google.dev/gemini-api/docs/caching), Gemini reuses precomputed KV-cache states across requests when the prompt prefix matches sequentially from Token 0.

### Implicit vs. Explicit Caching

| Mechanism | Supported Models | How It Works | Cost / Billing |
| :--- | :--- | :--- | :--- |
| **Implicit Caching** | Gemini 2.5, Gemini 3, **Gemini 4 (implicit only)** | Automatic; no setup API calls or storage fees. Detects matching prefixes from Token 0 and applies discounts automatically. | Discounted `cached_content_token_count` when prefix hits; zero storage fee. |
| **Explicit Caching** | Select Gemini 2.5 and Gemini 3 models (`GenerateContent` API) | Explicitly creates a cached resource with a custom TTL. | Guaranteed retention for the TTL, billed with prorated storage cost. |

### Minimum Token Floors
Caching only activates once the shared prefix meets the model's minimum token threshold ([Context Caching docs](https://ai.google.dev/gemini-api/docs/caching)):
- **Gemini 4 & Gemini 3 models:** **4,096 tokens** minimum.
- **Gemini 2.5 models:** **2,048 tokens** minimum.

### Fixed Prefix Serialization Order (Top → Bottom)
Gemini evaluates the cache sequentially from Token 0 in this order ([Context Caching docs](https://ai.google.dev/gemini-api/docs/caching)):
1. **Model config & server tools** (`thinking_config` / `thinking_level`, structured output schema, built-in tools like `code_execution`, `google_search`, `url_context`)
2. **Custom tools & function declarations**
3. **Developer `system_instruction`**
4. **Conversation history & user `contents`** (oldest turns first)

Any mutation in an earlier layer invalidates the entire downstream cache.

### Best Practices for Maximum Cache Hits
1. **Pin static content at Token 0:** Place large system instructions, repo docs, style guides, and deterministic tool schemas at the top; isolate dynamic user queries and recent turns at the end.
2. **Eliminate top-of-prompt cache-busters:** Never inject timestamps, current dates, UUIDs, trace IDs, or non-deterministically ordered JSON schema keys into `system_instruction` or tool definitions.
3. **Keep `thinking_level` & schema mode stable mid-session:** Because `thinking_config` and structured-output settings serialize *before* tools and `system_instruction`, toggling `effort` or JSON schema mid-conversation invalidates the entire prefix cache.
4. **Monitor `cached_content_token_count`:** Track `usage_metadata.cached_content_token_count` (or `usage.total_cached_tokens` in the Interactions API). Note that in `agy-toolshed-router`, `lib/agy-backend.js` and non-streaming responses in `lib/request-worker.js` should map `cachedContentTokenCount` / `cache_read_tokens` to `cache_read_input_tokens` so cache hits are visible in `lib/usage-observability.js`.
5. **Antigravity CLI (`agy`) quota & cold-spawn hygiene ([Antigravity docs](https://antigravity.google/docs/getting-started)):**
   - Keep agent scope narrow (`@file` references rather than broad repo crawls), as quota scales with total agent work.
   - Use **Explore → Plan → Execute** and local test runners to avoid uncached trial-and-error loops.
   - For headless router calls, pass ephemeral `--settings <router-settings.json>` and a minimal `--agent` to strip ~10k–30k tokens of unused built-in tools/MCPs/rules per cold spawn.

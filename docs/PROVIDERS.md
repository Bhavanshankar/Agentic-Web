# LLM Providers and Models

The runtime talks to any **OpenAI-compatible Chat Completions** endpoint that (a) allows browser CORS from your site's
origin and (b) supports function/tool calling. Agent definitions never name a vendor endpoint, so switching providers
changes nothing in the published network (NFR-POR-001).

## Recommended configuration (cost-effective, OpenAI key only)

| Setting | Value | Why |
|---|---|---|
| Provider | OpenAI | You have an OpenAI key; direct browser access works (verified, see below) |
| Model | `gpt-4o-mini` (or pinned `gpt-4o-mini-2024-07-18`) | Lowest-cost OpenAI model with reliable multi-step tool calling and support for temperature 0 + seed |
| Alternative | `gpt-4.1-nano` (cheaper, weaker reasoning) · `gpt-4.1-mini` (stronger, ~2.7× price) | Qualify with the eval harness first |
| Temperature / seed | 0 / 7 (runtime default) | Anti-drift |

Approximate list prices used by the cost meter (USD per 1M tokens, editable in `llm/price-catalog.js`; check
OpenAI's pricing page for current values): gpt-4o-mini 0.15 in / 0.60 out · gpt-4.1-nano 0.10 / 0.40 ·
gpt-4.1-mini 0.40 / 1.60 · gpt-5-mini 0.25 / 2.00 · gpt-5-nano 0.05 / 0.40.

A straightforward read-only question can use two model calls: the concierge selects the published read action, then answers from its result. Questions that need a specialist or multi-step work still use multiple sequential calls; a typical delegated message may use 3–6 model calls and ~6–15k input tokens → **≈ $0.001–0.003 with gpt-4o-mini**. The runtime caps each message at an estimated $0.05.

## Supported presets

| Preset | Base URL | Auth | Browser CORS | Notes |
|---|---|---|---|---|
| Demo mode | — | none | n/a | Offline scripted simulator, free, labelled "not AI" |
| OpenAI | `https://api.openai.com/v1` | `Authorization: Bearer sk-…` | ✓ reachable from `http://127.0.0.1:8080` (verified 2026-11-30: `GET /models` without key → HTTP 401, i.e. CORS passed) | Reasoning models (`gpt-5*`, `o*`) automatically omit temperature/seed and use `max_completion_tokens` |
| OpenRouter | `https://openrouter.ai/api/v1` | Bearer `sk-or-…` | ✓ per OpenRouter docs | Model ids like `openai/gpt-4o-mini` |
| Otari (hosted) | `https://api.otari.ai/api/v1` | Bearer `otk_v1_…` | ✓ per Otari docs; some models fail tool calls | EU keys use `https://eu.api.otari.ai/api/v1` (add to CSP) |
| Custom (LiteLLM, self-hosted Otari) | e.g. `http://127.0.0.1:4000/v1` | optional | your gateway must send CORS headers | Loopback HTTP allowed; others must be HTTPS and added to CSP via `EXTRA_CONNECT_SRC` |

## Failure handling (FR-LLM-008, NFR-REL-003)

| Symptom | Code | What the visitor sees |
|---|---|---|
| No key | `MISSING_KEY` | "Open ⚙ Settings and paste your … key, or switch to Demo mode." |
| Network/CORS block | `CORS` | "Could not reach <origin> … may block browser (CORS) requests" |
| 401/403 | `PROVIDER_AUTH` | "check that the API key is correct and active" |
| 404 | `PROVIDER` | "model … or endpoint not found" |
| 429 / quota | `RATE_LIMIT` | retried twice with backoff; quota exhaustion is not retried |
| 5xx | `PROVIDER` | retried twice with backoff |
| Slow model | `TIMEOUT` | after 45 s per call or 120 s per message |

**Settings → Test connection** calls `GET /models` to check reachability, the key, and that the model exists.

## Compatibility record (doc §17.4)

| Provider / model | Endpoint & auth | CORS | Structured/tool calling | Response time | Known failure modes | Status |
|---|---|---|---|---|---|---|
| Demo (scripted) | in-browser | n/a | emulated | < 5 ms | keyword-based, not AI | eval 45/45, see TEST_REPORT.md |
| OpenAI gpt-4o-mini | api.openai.com, Bearer | ✓ verified | chat-completions tools, `parallel_tool_calls:false` | measure with `npm run eval:openai` | may over-ask for confirmation in chat (rule 4 counters this) | **run the eval with your key to record results** |
| OpenAI gpt-4.1-mini / nano | same | ✓ | same | — | nano may skip delegation on complex requests | to be qualified |
| OpenAI gpt-5-mini / nano | same | ✓ | reasoning model, no temperature | slower | higher latency/cost per call | to be qualified |

Fill the "Response time" column from `reports/eval-openai-<model>.json` (each `model_call` trace entry has `durationMs`).

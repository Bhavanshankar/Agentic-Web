// Concrete STRATEGY + GoF ADAPTER: adapts any OpenAI-compatible Chat Completions
// endpoint (OpenAI, OpenRouter, Otari, LiteLLM, ...) to the LlmProvider interface.
//
// Credential rule (spec §4, NFR-SEC-002): the key lives only in this object and is
// attached only to requests sent to `baseUrl`. It is never logged, never put in a
// URL, never sent to peers, and `describe()` never includes it.
import { LlmProvider } from "./llm-provider.js";
import { AgenticError, ErrorCode } from "../core/errors.js";
import { redactString } from "../core/redact.js";

/** Reasoning models reject temperature/seed and use max_completion_tokens. */
export const isReasoningModel = (model) => /(^|\/)(o\d|gpt-5(?!-chat))/i.test(model ?? "");

// Some compatible providers place a function call in message.content instead
// of tool_calls. Accept only a whole, valid call to a tool offered this turn.
export function parseTextToolCall(content, tools = []) {
  if (typeof content !== "string" || content.length > 10_000) return null;
  const match = content.trim().match(/^<function=([A-Za-z][A-Za-z0-9_]*)>\s*(\{[\s\S]*\})$/);
  if (!match || !tools.some((tool) => tool.function?.name === match[1])) return null;
  try {
    const args = JSON.parse(match[2]);
    if (!args || typeof args !== "object" || Array.isArray(args)) return null;
    return { id: `text_call_${match[1]}`, name: match[1], arguments: JSON.stringify(args) };
  } catch {
    return null;
  }
}

export function assertSafeBaseUrl(baseUrl) {
  let u;
  try {
    u = new URL(baseUrl);
  } catch {
    throw new AgenticError(ErrorCode.PROVIDER, `Provider URL "${baseUrl}" is not a valid URL.`);
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback)) {
    throw new AgenticError(ErrorCode.PROVIDER, "Provider URL must use HTTPS (plain HTTP is allowed only for localhost).");
  }
  if (u.username || u.password) throw new AgenticError(ErrorCode.PROVIDER, "Provider URL must not contain credentials.");
  if (u.search) throw new AgenticError(ErrorCode.PROVIDER, "Provider URL must not contain a query string.");
  return u.href.replace(/\/+$/, "");
}

export class OpenAICompatibleProvider extends LlmProvider {
  #apiKey;
  #id;
  #label;
  #model;
  #baseUrl;

  constructor({ id = "openai", label = "OpenAI", baseUrl, model, apiKey = "", fetchFn = globalThis.fetch?.bind(globalThis), extraHeaders = {} }) {
    super();
    this.#id = id;
    this.#label = label;
    this.#model = model;
    this.#baseUrl = assertSafeBaseUrl(baseUrl);
    this.#apiKey = apiKey;
    this.fetchFn = fetchFn;
    this.extraHeaders = extraHeaders;
  }
  get id() {
    return this.#id;
  }
  get label() {
    return this.#label;
  }
  get model() {
    return this.#model;
  }
  get baseUrl() {
    return this.#baseUrl;
  }
  get hasKey() {
    return Boolean(this.#apiKey);
  }

  #headers() {
    const h = { "Content-Type": "application/json", ...this.extraHeaders };
    if (this.#apiKey) h.Authorization = `Bearer ${this.#apiKey}`;
    return h;
  }

  buildBody({ messages, tools, settings = {} }) {
    const body = { model: this.#model, messages };
    if (tools?.length) {
      body.tools = tools;
      body.tool_choice = "auto";
      body.parallel_tool_calls = false; // one tool call at a time: deterministic ordering, easier review
    }
    if (isReasoningModel(this.#model)) {
      body.max_completion_tokens = settings.maxTokens ? Math.max(settings.maxTokens * 3, 1500) : 2500;
      if (this.#id === "openai") body.reasoning_effort = settings.reasoningEffort ?? "low";
    } else {
      body.temperature = settings.temperature ?? 0; // anti-drift: greedy decoding
      body.top_p = 1;
      if (Number.isInteger(settings.seed)) body.seed = settings.seed; // best-effort reproducibility
      body.max_tokens = settings.maxTokens ?? 700;
    }
    return body;
  }

  async complete({ messages, tools, settings = {}, signal }) {
    if (!this.#apiKey && this.#id !== "custom") {
      throw new AgenticError(ErrorCode.MISSING_KEY, `Open ⚙ Settings and paste your ${this.#label} API key, or switch to Demo mode.`);
    }
    const url = `${this.#baseUrl}/chat/completions`;
    let res;
    try {
      res = await this.fetchFn(url, {
        method: "POST",
        headers: this.#headers(),
        body: JSON.stringify(this.buildBody({ messages, tools, settings })),
        signal,
        credentials: "omit",
        referrerPolicy: "no-referrer",
      });
    } catch (err) {
      if (signal?.aborted) throw err; // the Timeout decorator classifies aborts
      throw new AgenticError(
        ErrorCode.CORS,
        `Could not reach ${new URL(url).origin}. Check the provider URL, connection, or browser access (CORS); this failure is not retried automatically — see docs/PROVIDERS.md.`,
        { cause: err },
      );
    }
    if (!res.ok) throw await this.#httpError(res);
    let data;
    try {
      data = await res.json();
    } catch {
      throw new AgenticError(ErrorCode.PROVIDER, "The provider returned a response that is not JSON.", { retryable: true });
    }
    const choice = data?.choices?.[0];
    if (!choice) throw new AgenticError(ErrorCode.PROVIDER, "The provider returned no choices.", { retryable: true });
    const msg = choice.message ?? {};
    const textToolCall = !msg.tool_calls?.length ? parseTextToolCall(msg.content, tools) : null;
    const rawFunctionText = typeof msg.content === "string" && /^\s*<function=/.test(msg.content);
    return {
      content: rawFunctionText ? (textToolCall ? null : "The AI provider returned a function call I could not verify. Please try again.") : typeof msg.content === "string" ? msg.content : null,
      toolCalls: textToolCall ? [textToolCall] : (msg.tool_calls ?? [])
        .filter((t) => !t.type || t.type === "function")
        .map((t, i) => ({ id: t.id ?? `call_${i}`, name: t.function?.name ?? "", arguments: t.function?.arguments ?? "{}" })),
      usage: {
        input: data.usage?.prompt_tokens ?? 0,
        output: data.usage?.completion_tokens ?? 0,
        cached: data.usage?.prompt_tokens_details?.cached_tokens ?? 0,
      },
      model: data.model ?? this.#model,
      finishReason: choice.finish_reason,
    };
  }

  async #httpError(res) {
    let detail = "";
    try {
      const body = await res.json();
      detail = body?.error?.message ?? body?.message ?? "";
      if (body?.error?.code === "insufficient_quota") {
        return new AgenticError(ErrorCode.RATE_LIMIT, "Your provider account has no remaining quota or credit.");
      }
    } catch {
      /* body not JSON */
    }
    detail = redactString(String(detail)).slice(0, 300);
    const s = res.status;
    if (s === 401 || s === 403) return new AgenticError(ErrorCode.PROVIDER_AUTH, `HTTP ${s}: check that the API key is correct and active. ${detail}`);
    if (s === 404) return new AgenticError(ErrorCode.PROVIDER, `HTTP 404: model "${this.#model}" or endpoint not found. ${detail}`);
    if (s === 429) return new AgenticError(ErrorCode.RATE_LIMIT, `HTTP 429: too many requests. ${detail}`, { retryable: true });
    if (s >= 500) return new AgenticError(ErrorCode.PROVIDER, `HTTP ${s}: provider is having problems. ${detail}`, { retryable: true });
    return new AgenticError(ErrorCode.PROVIDER, `HTTP ${s}: ${detail || "request rejected"}`);
  }

  /** GET /models: verifies reachability (CORS), the key, and that the model exists (FR-LLM-008). */
  async testConnection() {
    let res;
    try {
      res = await this.fetchFn(`${this.#baseUrl}/models`, { headers: this.#headers(), credentials: "omit", referrerPolicy: "no-referrer" });
    } catch {
      return { ok: false, code: ErrorCode.CORS, message: `Could not reach ${new URL(this.#baseUrl).origin} from this page (network or CORS).` };
    }
    if (res.status === 401 || res.status === 403) return { ok: false, code: ErrorCode.PROVIDER_AUTH, message: "The provider rejected the API key." };
    if (!res.ok) return { ok: false, code: ErrorCode.PROVIDER, message: `The provider answered HTTP ${res.status}.` };
    try {
      const body = await res.json();
      const ids = (body?.data ?? []).map((m) => m.id);
      if (ids.length && !ids.includes(this.#model)) {
        return { ok: false, code: ErrorCode.PROVIDER, message: `Connected, but model "${this.#model}" is not listed by this provider.` };
      }
    } catch {
      /* model list is optional */
    }
    return { ok: true, message: `Connected to ${this.#label}; model "${this.#model}" is available.` };
  }
}

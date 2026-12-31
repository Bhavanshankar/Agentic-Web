// GoF DECORATOR: each class wraps an LlmProvider, keeps its interface, and adds
// exactly one cross-cutting concern. The factory stacks them:
//
//   Caching( CostMeter( Retry( Timeout( base provider ) ) ) )
//
// - Timeout:   every model call has a hard deadline (FR-RUN-006, NFR-PER-003).
// - Retry:     transient failures (429/5xx/network) retry with backoff. Model
//              calls have no side effects, so retrying them is safe. Site actions
//              are NEVER retried by the runtime (spec §3.1).
// - CostMeter: estimates spend per call and publishes it (cost visibility).
// - Caching:   identical deterministic requests are answered from memory: no cost.
import { LlmProvider } from "./llm-provider.js";
import { AgenticError, ErrorCode } from "../core/errors.js";
import { PriceCatalog } from "./price-catalog.js";

export class ProviderDecorator extends LlmProvider {
  constructor(inner) {
    super();
    this.inner = inner;
  }
  get id() {
    return this.inner.id;
  }
  get label() {
    return this.inner.label;
  }
  get model() {
    return this.inner.model;
  }
  get baseUrl() {
    return this.inner.baseUrl;
  }
  get isSimulated() {
    return this.inner.isSimulated;
  }
  get hasKey() {
    return this.inner.hasKey;
  }
  complete(request) {
    return this.inner.complete(request);
  }
  testConnection() {
    return this.inner.testConnection();
  }
  describe() {
    return this.inner.describe();
  }
}

export class TimeoutDecorator extends ProviderDecorator {
  constructor(inner, timeoutMs = 45_000) {
    super(inner);
    this.timeoutMs = timeoutMs;
  }
  async complete(request) {
    const controller = new AbortController();
    let timedOut = false;
    const ms = Math.max(1000, Math.min(this.timeoutMs, request.deadlineMs ?? Infinity));
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, ms);
    const outer = request.signal;
    const onAbort = () => controller.abort();
    outer?.addEventListener?.("abort", onAbort, { once: true });
    try {
      return await this.inner.complete({ ...request, signal: controller.signal });
    } catch (err) {
      if (timedOut) throw new AgenticError(ErrorCode.TIMEOUT, `The model did not answer within ${Math.round(ms / 1000)} s.`, { retryable: true });
      if (outer?.aborted) throw new AgenticError(ErrorCode.CANCELLED, "Stopped by the visitor.");
      throw err;
    } finally {
      clearTimeout(timer);
      outer?.removeEventListener?.("abort", onAbort);
    }
  }
}

export class RetryDecorator extends ProviderDecorator {
  constructor(inner, { retries = 2, baseDelayMs = 700, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onRetry } = {}) {
    super(inner);
    Object.assign(this, { retries, baseDelayMs, sleep, onRetry });
  }
  async complete(request) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.inner.complete(request);
      } catch (err) {
        // Browser fetch failures are ambiguous network/CORS errors. Repeating
        // them cannot fix a CORS policy and only makes the visitor wait longer.
        const retryable = err instanceof AgenticError && err.retryable && err.code !== ErrorCode.TIMEOUT && err.code !== ErrorCode.CORS;
        if (!retryable || attempt >= this.retries || request.signal?.aborted) throw err;
        const delay = this.baseDelayMs * 2 ** attempt + Math.floor(Math.random() * 200);
        this.onRetry?.({ attempt: attempt + 1, delayMs: delay, code: err.code });
        await this.sleep(delay);
      }
    }
  }
}

export class CostMeterDecorator extends ProviderDecorator {
  constructor(inner, { bus, ledger } = {}) {
    super(inner);
    this.bus = bus;
    this.ledger = ledger ?? { calls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, usd: 0 };
  }
  async complete(request) {
    const res = await this.inner.complete(request);
    const usd = PriceCatalog.getInstance().estimateUsd(res.model ?? this.model, res.usage);
    res.costUsd = usd;
    this.ledger.calls += 1;
    this.ledger.inputTokens += res.usage?.input ?? 0;
    this.ledger.outputTokens += res.usage?.output ?? 0;
    this.ledger.cachedTokens += res.usage?.cached ?? 0;
    this.ledger.usd += usd;
    this.bus?.emit("usage", { ...this.ledger, lastCallUsd: usd, model: res.model ?? this.model });
    return res;
  }
}

export class CachingDecorator extends ProviderDecorator {
  constructor(inner, { maxEntries = 64 } = {}) {
    super(inner);
    this.maxEntries = maxEntries;
    this.cache = new Map();
    this.hits = 0;
  }
  async complete(request) {
    const deterministic = (request.settings?.temperature ?? 0) === 0;
    if (!deterministic) return this.inner.complete(request);
    const key = JSON.stringify([this.inner.id, this.inner.model, request.messages, request.tools, request.settings]);
    if (this.cache.has(key)) {
      const hit = this.cache.get(key);
      this.cache.delete(key); // LRU refresh
      this.cache.set(key, hit);
      this.hits += 1;
      return { ...structuredClone(hit), usage: { input: 0, output: 0, cached: 0 }, costUsd: 0, fromCache: true };
    }
    const res = await this.inner.complete(request);
    this.cache.set(key, structuredClone(res));
    if (this.cache.size > this.maxEntries) this.cache.delete(this.cache.keys().next().value);
    return res;
  }
  clear() {
    this.cache.clear();
  }
}

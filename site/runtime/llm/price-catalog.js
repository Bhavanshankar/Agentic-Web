// GoF SINGLETON: one shared, process-wide catalog of model prices used for the
// cost meter and the per-request cost budget. Prices are USD per 1M tokens and
// are ESTIMATES that the operator can override with setPrice(). Check your
// provider's pricing page; these defaults are only used for budgeting.

const DEFAULT_PRICES = {
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
  "gpt-4.1-nano": { input: 0.1, output: 0.4 },
  "gpt-4.1-mini": { input: 0.4, output: 1.6 },
  "gpt-4.1": { input: 2.0, output: 8.0 },
  "gpt-4o": { input: 2.5, output: 10.0 },
  "gpt-5-nano": { input: 0.05, output: 0.4 },
  "gpt-5-mini": { input: 0.25, output: 2.0 },
  "gpt-5": { input: 1.25, output: 10.0 },
  "demo-scripted": { input: 0, output: 0 },
  "scripted-test": { input: 0, output: 0 },
};
const UNKNOWN_MODEL_PRICE = { input: 1.0, output: 4.0 }; // conservative so budgets stay safe

export class PriceCatalog {
  static #instance = null;
  #prices = new Map(Object.entries(DEFAULT_PRICES));

  static getInstance() {
    if (!PriceCatalog.#instance) PriceCatalog.#instance = new PriceCatalog();
    return PriceCatalog.#instance;
  }

  setPrice(model, { input, output }) {
    this.#prices.set(model, { input, output });
  }

  lookup(model) {
    const name = String(model ?? "").replace(/^[a-z0-9-]+\//i, "").replace(/-\d{4}-\d{2}-\d{2}$/, "").toLowerCase();
    let best = null;
    for (const key of this.#prices.keys()) if (name.startsWith(key) && (!best || key.length > best.length)) best = key;
    return best ? { ...this.#prices.get(best), known: true } : { ...UNKNOWN_MODEL_PRICE, known: false };
  }

  /** Estimated USD for one call. Cached input tokens are billed at ~50% by most providers. */
  estimateUsd(model, { input = 0, output = 0, cached = 0 } = {}) {
    const p = this.lookup(model);
    const billedInput = input - cached + cached * 0.5;
    return (billedInput * p.input + output * p.output) / 1_000_000;
  }
}

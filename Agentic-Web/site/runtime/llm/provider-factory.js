// GoF FACTORY METHOD: one place that turns a visitor's provider settings into a
// ready-to-use, fully decorated LlmProvider. Callers never `new` a provider.
import { OpenAICompatibleProvider } from "./openai-compatible-provider.js";
import { DemoProvider } from "./demo-provider.js";
import { TimeoutDecorator, RetryDecorator, CostMeterDecorator, CachingDecorator } from "./provider-decorators.js";
import { AgenticError, ErrorCode } from "../core/errors.js";

/** Router presets shown in the settings dialog (FR-LLM-001..003, FR-LLM-009). */
export const PROVIDER_PRESETS = Object.freeze({
  demo: {
    label: "Demo mode — free, offline, scripted (no AI)",
    baseUrl: "",
    models: ["demo-scripted"],
    defaultModel: "demo-scripted",
    requiresKey: false,
  },
  openai: {
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    models: ["gpt-4o-mini", "gpt-4.1-mini", "gpt-4.1-nano", "gpt-5-mini", "gpt-5-nano"],
    defaultModel: "gpt-4o-mini",
    requiresKey: true,
    keyHint: "sk-…  (create one at platform.openai.com/api-keys)",
  },
  openrouter: {
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    models: ["openai/gpt-4o-mini", "openai/gpt-4.1-mini"],
    defaultModel: "openai/gpt-4o-mini",
    requiresKey: true,
    keyHint: "sk-or-…",
  },
  otari: {
    label: "Otari (hosted)",
    baseUrl: "https://api.otari.ai/api/v1",
    models: ["openai/gpt-4o-mini"],
    defaultModel: "openai/gpt-4o-mini",
    requiresKey: true,
    keyHint: "otk_v1_…",
  },
  custom: {
    label: "Custom OpenAI-compatible endpoint (LiteLLM, self-hosted Otari, …)",
    baseUrl: "http://127.0.0.1:4000/v1",
    models: [],
    defaultModel: "",
    requiresKey: false,
  },
});

/** Recommended default: cheapest reliable tool-calling model in the OpenAI family. */
export const RECOMMENDED = { provider: "openai", model: "gpt-4o-mini" };

export class ProviderFactory {
  /** Factory method for the undecorated concrete strategy. */
  static createBase(config, { fetchFn } = {}) {
    const preset = PROVIDER_PRESETS[config.provider];
    if (!preset) throw new AgenticError(ErrorCode.PROVIDER, `Unknown provider "${config.provider}".`);
    if (config.provider === "demo") return new DemoProvider();
    const model = (config.model || preset.defaultModel || "").trim();
    if (!model) throw new AgenticError(ErrorCode.PROVIDER, "Enter a model name.");
    return new OpenAICompatibleProvider({
      id: config.provider,
      label: preset.label,
      baseUrl: (config.baseUrl || preset.baseUrl).trim(),
      model,
      apiKey: (config.apiKey ?? "").trim(),
      fetchFn,
      extraHeaders: config.provider === "openrouter" ? { "X-Title": "Open Agentic Web demo" } : {},
    });
  }

  /** Full product: base strategy wrapped in the standard decorator stack. */
  static create(config, { fetchFn, bus, ledger, timeoutMs = 45_000, retries = 2, cache = true, onRetry } = {}) {
    let p = ProviderFactory.createBase(config, { fetchFn });
    p = new TimeoutDecorator(p, timeoutMs);
    p = new RetryDecorator(p, { retries, onRetry });
    p = new CostMeterDecorator(p, { bus, ledger });
    if (cache) p = new CachingDecorator(p);
    return p;
  }
}

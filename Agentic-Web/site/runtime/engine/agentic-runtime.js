// GoF FACADE: the single, simple entry point a website (or test, or eval harness)
// uses. Behind it sit the loader, builder, validators, provider factory and
// decorators, tool factory, guard chains, executor, peer runner and trace.
//
//   const rt = await AgenticRuntime.create({ siteBase, hooks, providerConfig });
//   const reply = await rt.send("Which pastries are vegan?");
import { EventBus } from "../core/event-bus.js";
import { Trace } from "../core/trace.js";
import { AgenticError, ErrorCode, toUserMessage } from "../core/errors.js";
import { NetworkLoader } from "../network/network-loader.js";
import { ActionRegistry } from "../tools/action-registry.js";
import { ToolFactory } from "../tools/tool-factory.js";
import { ProviderFactory } from "../llm/provider-factory.js";
import { LlmProvider } from "../llm/llm-provider.js";
import { PeerPolicy, ConsentRegistry } from "../harness/peer-policy.js";
import { ExecutionBudget, resolveLimits } from "../harness/budget.js";
import { InputGuard } from "../harness/input-guard.js";
import { AgentExecutor } from "./agent-executor.js";
import { PeerRunner } from "./peer-runner.js";
import { RunContext } from "./run-context.js";
import { Conversation } from "./conversation.js";
import { AgentNode, SiteActionRef } from "../network/network-model.js";

const denyAll = async () => false;
const denyConsent = async () => ({ approved: false });

export class AgenticRuntime {
  /**
   * @param {object} o
   * @param {string} o.siteBase           URL of the folder holding agent-manifest.json
   * @param {string} [o.networkName]      which published network to run (default: first)
   * @param {Function} [o.fetchFn]
   * @param {{confirm?: Function, consent?: Function}} [o.hooks]  UI callbacks; default = deny (fail closed)
   * @param {object|LlmProvider} [o.provider]  provider config or instance (default demo)
   * @param {Function} [o.registerActions] (registry, manifest) => void ; default: import manifest actions.module
   * @param {object} [o.limits] execution-limit overrides (clamped to HARD_MAX)
   * @param {object} [o.settings] model settings (temperature, seed, maxTokens)
   */
  static async create(o) {
    const rt = new AgenticRuntime(o);
    await rt.init();
    return rt;
  }

  constructor(o) {
    this.opts = o;
    this.siteBase = new URL(o.siteBase).href.replace(/[^/]*$/, "");
    this.siteOrigin = new URL(this.siteBase).origin;
    this.fetchFn = o.fetchFn ?? globalThis.fetch?.bind(globalThis);
    this.bus = o.bus ?? new EventBus();
    this.trace = new Trace(this.bus);
    this.hooks = { confirm: o.hooks?.confirm ?? denyAll, consent: o.hooks?.consent ?? denyConsent };
    this.consentRegistry = new ConsentRegistry();
    this.idempotency = new Map();
    this.disabledTools = new Set();
    this.inputGuard = new InputGuard();
    this.sessionUsage = { calls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, usd: 0 };
    this.busy = false;
  }

  async init() {
    const span = this.trace.span("runtime_init", { siteBase: this.siteBase });
    try {
      this.loader = new NetworkLoader({ fetchFn: this.fetchFn, trace: this.trace });
      this.manifest = await this.loader.loadManifest(this.siteBase);
      const entry = this.opts.networkName ? this.manifest.networks.find((n) => n.name === this.opts.networkName) : this.manifest.networks[0];
      if (!entry) throw new AgenticError(ErrorCode.NETWORK_LOAD, `Network "${this.opts.networkName}" is not in the manifest.`);
      this.policy = PeerPolicy.fromManifest(this.manifest, this.siteOrigin);
      this.limits = resolveLimits(this.manifest.limits, this.opts.limits);

      this.actionRegistry = new ActionRegistry({ exposed: this.manifest.actions?.agentTools ?? [] });
      await this.#registerActions();
      const missing = (this.manifest.actions?.agentTools ?? []).filter((n) => !this.actionRegistry.get(n));
      if (missing.length) this.trace.record("actions_missing", { missing, note: "Declared but not registered; these tools fail closed." });

      const { model } = await this.loader.loadNetwork({ base: this.siteBase, networkName: entry.name, manifest: this.manifest, actionNames: this.actionRegistry.names() });
      this.network = model;
      this.history = new Conversation({ maxTurns: this.limits.maxHistoryTurns });

      this.executor = new AgentExecutor({ getProvider: () => this.provider, settings: this.opts.settings });
      this.peerRunner = new PeerRunner({ loader: this.loader, executor: this.executor });
      this.executor.toolFactory = new ToolFactory({
        executor: this.executor,
        peerRunner: this.peerRunner,
        actionRegistry: this.actionRegistry,
        policy: this.policy,
        consentRegistry: this.consentRegistry,
        hooks: this.hooks,
        idempotency: this.idempotency,
        isEnabled: (name) => !this.disabledTools.has(name),
        siteOrigin: this.siteOrigin,
        fetchFn: this.fetchFn,
        actionTimeoutMs: this.opts.actionTimeoutMs ?? 10_000,
      });
      this.setProvider(this.opts.provider ?? { provider: "demo" });
      span.end({ status: "ok", network: model.name, hash: model.hash, front: model.frontMan.name });
    } catch (err) {
      span.end({ status: "error", code: err.code });
      throw err;
    }
  }

  async #registerActions() {
    if (this.opts.registerActions) return this.opts.registerActions(this.actionRegistry, this.manifest);
    const mod = this.manifest.actions?.module;
    if (!mod) return;
    const url = new URL(mod, this.siteBase);
    if (url.origin !== this.siteOrigin) throw new AgenticError(ErrorCode.PERMISSION, "Action modules must be on the site's own origin.");
    const m = await import(url.href);
    if (typeof m.registerActions !== "function") throw new AgenticError(ErrorCode.NETWORK_LOAD, `${mod} does not export registerActions(registry)`);
    await m.registerActions(this.actionRegistry);
  }

  /** Accepts a provider config ({provider, model, baseUrl, apiKey}) or a ready LlmProvider. */
  setProvider(configOrProvider) {
    if (configOrProvider instanceof LlmProvider) this.provider = configOrProvider;
    else {
      this.provider = ProviderFactory.create(configOrProvider, {
        fetchFn: this.fetchFn,
        bus: this.bus,
        ledger: this.sessionUsage,
        onRetry: (info) => this.trace.record("model_retry", info),
      });
    }
    this.trace.record("provider_selected", this.provider.describe());
    this.bus.emit("provider", this.provider.describe());
    return this.provider.describe();
  }

  /**
   * Handle one visitor message end-to-end.
   * @returns {Promise<{ok, text, widgets, receipts, provenance, usage, simulated, error?, code?}>}
   */
  async send(rawText, { signal, slyData = {} } = {}) {
    if (this.busy) return { ok: false, code: ErrorCode.INPUT_REJECTED, error: "Please wait for the current answer to finish." };
    const input = this.inputGuard.inspect(rawText);
    if (input.blocked) return { ok: false, code: ErrorCode.INPUT_REJECTED, error: input.blocked };
    this.busy = true;
    const budget = new ExecutionBudget(this.limits);
    const ctx = new RunContext({ budget, trace: this.trace, bus: this.bus, chain: [this.network.key], slyData, signal, originalRequest: input.text });
    ctx.facts.addText(input.text);
    if (input.flags.length) this.trace.record("input_flags", { flags: input.flags });
    const span = this.trace.span("request", { network: this.network.name, provider: this.provider.id, model: this.provider.model });
    try {
      const out = await this.executor.runFront(this.network, input.text, this.history, ctx);
      this.history.add(input.text, out.text);
      span.end({ status: "ok", ...budget.snapshot(), limits: undefined });
      return {
        ok: true,
        text: out.text,
        verified: out.verified,
        widgets: ctx.widgets,
        receipts: ctx.receipts,
        provenance: ctx.provenance,
        usage: budget.snapshot(),
        simulated: this.provider.isSimulated,
        inputFlags: input.flags,
      };
    } catch (err) {
      span.end({ status: "error", code: err.code });
      this.trace.record("request_failed", { code: err.code ?? "UNKNOWN", message: err.message });
      return {
        ok: false,
        code: err.code ?? "UNKNOWN",
        error: toUserMessage(err),
        receipts: ctx.receipts,
        widgets: [],
        usage: budget.snapshot(),
        simulated: this.provider.isSimulated,
      };
    } finally {
      this.busy = false;
    }
  }

  /**
   * Invoke one registered site action outside an agent loop (used for WebMCP).
   * It still passes through the full guard chain: schema, confirmation, stale state.
   */
  async invokeSiteAction(actionName, args) {
    const node = new AgentNode({ name: "webmcp_client", description: "WebMCP caller", parameters: { type: "object" }, instructions: "-", networkName: this.network.name });
    const ref = new SiteActionRef({ actionName });
    node.add(ref);
    const { tools } = this.executor.toolFactory.createFor(node, this.network);
    const ctx = new RunContext({ budget: new ExecutionBudget(this.limits), trace: this.trace, bus: this.bus, chain: [this.network.key] });
    return tools.get(ref.name).invoke(JSON.stringify(args ?? {}), ctx, { agentName: "webmcp" });
  }

  // ---- administration & diagnostics (FR-ADM-002/005) ----
  setToolEnabled(name, enabled) {
    enabled ? this.disabledTools.delete(name) : this.disabledTools.add(name);
    this.trace.record("admin_tool_toggle", { tool: name, enabled });
  }
  setPeerEnabled(origin, enabled) {
    enabled ? this.policy.disabled.delete(origin) : this.policy.disabled.add(origin);
    this.trace.record("admin_peer_toggle", { origin, enabled });
  }
  clearConversation() {
    this.history.clear();
    this.consentRegistry.forgetAll();
    this.trace.record("conversation_cleared");
  }
  diagnostics() {
    return {
      network: { name: this.network.name, front: this.network.frontMan.name, hash: this.network.hash, inventory: this.network.inventory() },
      provider: this.provider.describe(),
      limits: this.limits,
      peerPolicy: this.policy.describe(),
      consentRemembered: this.consentRegistry.list(),
      actions: this.actionRegistry.list().map((a) => ({ ...a, enabled: !this.disabledTools.has(`website_${a.name}`) })),
      disabledTools: [...this.disabledTools],
      sessionUsage: { ...this.sessionUsage, usd: Number(this.sessionUsage.usd.toFixed(6)) },
      trace: this.trace.snapshot().slice(-120),
    };
  }
}

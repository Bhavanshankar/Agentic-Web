// GoF ABSTRACT FACTORY + PROXY.
//
// ToolFactory turns each child of an AgentNode (Composite) into a runtime tool
// of the right family — AgentTool, SiteActionTool, PeerNetworkTool, McpTool,
// RenderFormTool or UnavailableTool — and wraps every one of them in a
// GuardedToolProxy with the guard chain for its kind.
//
// GuardedToolProxy has the same interface as the real tool (name, kind,
// inputSchema, invoke) but controls access to it: nothing reaches a real tool
// except through the proxy's Chain of Responsibility, and every call is traced
// with tool name, outcome, duration and confirmation status (FR-MCP-005).
import { AgenticError, ErrorCode, toToolError } from "../core/errors.js";
import { ActionCommand } from "./action-command.js";
import { McpClient } from "./mcp-client.js";
import {
  buildChain,
  ArgumentParseGuard,
  RegistryGuard,
  BudgetGuard,
  SchemaGuard,
  IdempotencyGuard,
  StaleStateGuard,
  ConfirmationGuard,
  PeerPolicyGuard,
  CycleGuard,
  ConsentGuard,
  ExecuteHandler,
} from "../harness/guards.js";
import { ModelToolSchemaVisitor } from "../network/network-model.js";
import { normalizeCheckoutForm } from "../engine/checkout-helpers.js";

// ---------- Real tools (one per product family) ---------------------------------------

class AgentTool {
  kind = "agent";
  available = true;
  constructor(node, network, executor) {
    Object.assign(this, { node, network, executor, name: node.name, inputSchema: node.parameters });
  }
  async invoke(args, ctx) {
    const answer = await this.executor.runSubAgent(this.node, this.network, args, ctx);
    return { status: "succeeded", result: { agent: this.name, answer: answer.text, verified: answer.verified } };
  }
}

class SiteActionTool {
  kind = "site_action";
  available = true;
  constructor(action, actionTimeoutMs) {
    this.action = action;
    this.name = `website_${action.name}`;
    this.inputSchema = action.inputSchema;
    this.effect = action.effect;
    this.versionField = action.versionField ?? null;
    this.actionTimeoutMs = actionTimeoutMs;
  }
  preview(args) {
    return this.action.preview?.(args);
  }
  async invoke(args, ctx, inv) {
    const out = await new ActionCommand(this.action, args, {
      proposalId: inv?.proposal?.id ?? null,
      serverProposalId: inv?.proposal?.serverProposalId ?? null,
      timeoutMs: this.actionTimeoutMs,
    }).execute();
    ctx.receipts.push(out.receipt);
    ctx.facts.recordReceipt(out.receipt);
    ctx.trace.record("receipt", out.receipt);
    ctx.bus?.emit("receipt", out.receipt);
    return out;
  }
}

class PeerNetworkTool {
  kind = "peer";
  available = true;
  constructor(ref, peerRunner, allowedSlyFields = []) {
    Object.assign(this, { ref, peerRunner, allowedSlyFields, name: ref.name, inputSchema: ref.parameters, origin: ref.origin, label: ref.label, networkKey: ref.url });
  }
  invoke(args, ctx) {
    return this.peerRunner.run(this.ref, args.request, ctx, { allowedSlyFields: this.allowedSlyFields });
  }
}

class McpTool {
  kind = "mcp";
  available = true;
  constructor(ref, fetchFn) {
    Object.assign(this, { ref, name: ref.name, inputSchema: ref.parameters, origin: ref.origin, label: ref.url });
    this.client = new McpClient(ref.url, { fetchFn });
  }
  async invoke(args) {
    if (this.ref.allowedTools && !this.ref.allowedTools.includes(args.tool)) {
      throw new AgenticError(ErrorCode.PERMISSION, `MCP tool "${args.tool}" is not exposed to this agent.`);
    }
    const result = await this.client.callTool(args.tool, args.arguments);
    return { status: "succeeded", result, provenance: { mcp: this.ref.url, tool: args.tool } };
  }
}

class RenderFormTool {
  kind = "builtin";
  available = true;
  constructor(ref) {
    Object.assign(this, { name: ref.name, inputSchema: ref.parameters });
  }
  async invoke(args, ctx, inv) {
    const id = `form-${ctx.widgets.length + 1}`;
    let widget;
    let omitted = [];
    if (inv?.agentName === "order_assistant") {
      const normalized = normalizeCheckoutForm(args);
      widget = { ...normalized.form, id };
      omitted = normalized.omitted;
    } else {
      widget = { type: "form", id, ...structuredClone(args) };
    }
    ctx.widgets.push(widget);
    return {
      status: "succeeded",
      result: {
        ok: true,
        shown: true,
        note: "The form is shown to the visitor below your reply. Reply briefly and wait; do not invent the values.",
        ...(omitted.length ? { unsupported_fields_omitted: omitted } : {}),
      },
    };
  }
}

class UnavailableTool {
  available = false;
  constructor(name, kind, reason) {
    Object.assign(this, { name, kind, unavailableReason: reason, inputSchema: { type: "object" } });
  }
  async invoke() {
    throw new AgenticError(ErrorCode.PERMISSION, this.unavailableReason);
  }
}

// ---------- Proxy ----------------------------------------------------------------------

export class GuardedToolProxy {
  constructor(real, chain) {
    this.real = real;
    this.chain = chain;
  }
  get name() {
    return this.real.name;
  }
  get kind() {
    return this.real.kind;
  }
  get inputSchema() {
    return this.real.inputSchema;
  }
  async invoke(rawArgs, ctx, { callId, agentName } = {}) {
    const span = ctx.trace.span("tool_call", { tool: this.name, kind: this.kind, agent: agentName, effect: this.real.effect });
    ctx.bus?.emit("activity", { kind: "tool", tool: this.name, toolKind: this.kind, agent: agentName });
    try {
      const out = await this.chain.handle({ tool: this.real, rawArgs, ctx, callId, agentName });
      span.end({ status: out?.status ?? "succeeded", confirmation: out?.proposalState, duplicate: out?.duplicate || undefined });
      return out;
    } catch (err) {
      const envelope = toToolError(err);
      span.end({ status: envelope.status, code: envelope.error.code });
      // Budget overruns, visitor cancellation and model-provider failures stop the whole request.
      if (err instanceof AgenticError && (err.code === ErrorCode.BUDGET || err.code === ErrorCode.CANCELLED || err.fromProvider)) throw err;
      return envelope;
    }
  }
}

// ---------- Factory ---------------------------------------------------------------------

export class ToolFactory {
  /**
   * deps: { executor, peerRunner, actionRegistry (null inside peer networks), policy,
   *         consentRegistry, hooks: {confirm, consent}, idempotency, isEnabled,
   *         siteOrigin, fetchFn, actionTimeoutMs }
   */
  constructor(deps) {
    this.deps = deps;
  }

  /** @returns {{tools: Map<string, GuardedToolProxy>, schemas: object[]}} */
  createFor(agentNode, network, { isPeer = false } = {}) {
    const d = this.deps;
    const registry = isPeer ? null : d.actionRegistry;
    const schemaVisitor = new ModelToolSchemaVisitor({ actionRegistry: registry });
    const tools = new Map();
    const schemas = [];
    for (const child of agentNode.children) {
      const real = this.#createReal(child, network, registry, isPeer, agentNode);
      tools.set(child.name, new GuardedToolProxy(real, this.#chainFor(real)));
      schemas.push(child.accept(schemaVisitor));
    }
    return { tools, schemas };
  }

  #createReal(child, network, registry, isPeer, agentNode) {
    const d = this.deps;
    switch (child.kind) {
      case "agent":
        return new AgentTool(child, network, d.executor);
      case "site_action": {
        if (isPeer) return new UnavailableTool(child.name, "site_action", "A partner network's own website actions are not available to callers (FR-PEER-007).");
        const action = registry?.get(child.actionName);
        if (!action) return new UnavailableTool(child.name, "site_action", "This website action is not registered in this browser.");
        return new SiteActionTool(action, d.actionTimeoutMs);
      }
      case "peer":
        return new PeerNetworkTool(child, d.peerRunner, agentNode.allow?.to_downstream?.sly_data ?? []);
      case "mcp":
        return new McpTool(child, d.fetchFn);
      case "builtin":
        return new RenderFormTool(child);
      default:
        return new UnavailableTool(child.name, child.kind, "Unsupported tool kind.");
    }
  }

  #chainFor(real) {
    const d = this.deps;
    const head = [new ArgumentParseGuard(), new RegistryGuard(d.isEnabled), new BudgetGuard(), new SchemaGuard()];
    const getVersion = () => d.actionRegistry?.stateVersion();
    switch (real.kind) {
      case "site_action":
        return buildChain(
          ...head,
          new IdempotencyGuard(d.idempotency),
          new StaleStateGuard(getVersion, "before_review"),
          new ConfirmationGuard({ confirm: d.hooks.confirm, getVersion, destination: d.siteOrigin }),
          new StaleStateGuard(getVersion, "after_approval"),
          new ExecuteHandler(),
        );
      case "peer":
        return buildChain(...head, new PeerPolicyGuard(d.policy), new CycleGuard(), new ConsentGuard({ consent: d.hooks.consent, registry: d.consentRegistry }), new ExecuteHandler());
      case "mcp":
        return buildChain(...head, new PeerPolicyGuard(d.policy), new ConsentGuard({ consent: d.hooks.consent, registry: d.consentRegistry }), new ExecuteHandler());
      default:
        return buildChain(...head, new ExecuteHandler());
    }
  }
}

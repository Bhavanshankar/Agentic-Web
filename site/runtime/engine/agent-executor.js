// GoF TEMPLATE METHOD: AgentRun.execute() is the fixed agent loop
//   charge budget -> build tools -> build messages -> [model -> tools]* -> verify -> answer
// and subclasses override only the variable steps (system prompt, prior messages,
// user content). FrontAgentRun, SubAgentRun and PeerFrontAgentRun share every
// safety step because those steps live in the template, not in the subclasses.
import { AgenticError, ErrorCode } from "../core/errors.js";
import { HARNESS_RULES, PEER_RULES, subAgentUserContent, serializeToolResult } from "./prompts.js";
import { OutputValidator, repairPrompt } from "../harness/output-validator.js";
import { directHandoffAnswer, formatBakeryRead } from "./fast-answers.js";

export class AgentRun {
  constructor({ executor, node, network, ctx }) {
    Object.assign(this, { executor, node, network, ctx });
  }

  // ---- hooks (overridable steps) ----
  systemPrompt() {
    const peer = this.ctx.isPeer ? `\n\n${PEER_RULES}` : "";
    return `${HARNESS_RULES}${peer}\n\n# Agent "${this.node.name}" of network "${this.network.name}"\n${this.node.instructions}`;
  }
  priorMessages() {
    return [];
  }
  userContent() {
    throw new Error("abstract");
  }

  // ---- the template method ----
  async execute() {
    const { ctx, node, network, executor } = this;
    ctx.budget.chargeAgentInvocation(ctx.depth);
    ctx.bus?.emit("activity", { kind: "agent", agent: node.name, network: network.name, depth: ctx.depth, peer: ctx.isPeer });
    const span = ctx.trace.span("agent", { agent: node.name, network: network.name, depth: ctx.depth, peer: ctx.isPeer || undefined });
    try {
      const { tools, schemas } = executor.toolFactory.createFor(node, network, { isPeer: ctx.isPeer });
      ctx.facts.addText(node.instructions); // published instructions are authoritative for that network
      const messages = [{ role: "system", content: this.systemPrompt() }, ...this.priorMessages(), { role: "user", content: this.userContent() }];
      const maxSteps = Math.min(network.maxSteps ?? Infinity, ctx.budget.limits.maxStepsPerAgent);
      let repairsLeft = executor.maxRepairs;

      for (let step = 0; step < maxSteps; step++) {
        ctx.budget.chargeModelCall();
        const res = await executor.callModel({ messages, tools: schemas, ctx, agent: node.name });

        if (res.toolCalls?.length) {
          messages.push({
            role: "assistant",
            content: res.content ?? null,
            tool_calls: res.toolCalls.map((tc) => ({ id: tc.id, type: "function", function: { name: tc.name, arguments: tc.arguments } })),
          });
          for (const tc of res.toolCalls) {
            const out = await this.#dispatch(tc, tools);
            ctx.facts.addData(out?.result);
            if (out?.provenance) ctx.provenance.push(out.provenance);

            // The read tool is the source of truth; a fixed formatter can
            // answer these narrow questions without another provider call.
            // Delegated agents and partner agents already validate their own
            // answer, so the concierge can relay it without another model call.
            if (ctx.depth === 0 && !ctx.isPeer && res.toolCalls.length === 1) {
              const tool = tools.get(tc.name);
              let direct = directHandoffAnswer(tool, out);
              if (!direct && tool?.kind === "site_action" && tool.real?.action?.name === "get_bakery_info" && out?.status === "succeeded") {
                let args = {};
                try { args = typeof tc.arguments === "string" ? JSON.parse(tc.arguments || "{}") : tc.arguments ?? {}; } catch { /* malformed arguments are handled by the guarded tool */ }
                direct = { text: formatBakeryRead(args, out.result, this.text ?? ""), verified: true };
                if (!direct.text) direct = null;
              }
              if (direct) {
                const verdict = executor.validator.validate(direct.text, ctx.facts);
                if (verdict.ok) {
                  ctx.trace.record("fast_answer", { agent: node.name, tool: tc.name, kind: tool?.kind });
                  span.end({ status: "ok", steps: step + 1, verified: direct.verified, fastAnswer: true });
                  return { text: direct.text, verified: direct.verified };
                }
              }
            }
            messages.push({ role: "tool", tool_call_id: tc.id, content: serializeToolResult(out) });
          }
          continue;
        }

        let text = (res.content ?? "").trim();
        const verdict = executor.validator.validate(text, ctx.facts);
        if (!verdict.ok) {
          ctx.trace.record("harness_violation", { agent: node.name, violations: verdict.violations });
          if (repairsLeft-- > 0) {
            messages.push({ role: "assistant", content: text || "(empty)" });
            messages.push({ role: "user", content: repairPrompt(verdict.violations) });
            continue;
          }
          text = executor.validator.sanitize(text, verdict.violations);
          ctx.trace.record("harness_sanitized", { agent: node.name, rules: verdict.violations.map((v) => v.rule) });
        }
        span.end({ status: "ok", steps: step + 1, verified: verdict.ok });
        return { text, verified: verdict.ok };
      }
      throw new AgenticError(ErrorCode.BUDGET, `Agent "${node.name}" did not finish within ${maxSteps} steps.`);
    } catch (err) {
      span.end({ status: "error", code: err.code });
      throw err;
    }
  }

  async #dispatch(tc, tools) {
    const tool = tools.get(tc.name);
    if (!tool) {
      // A hallucinated or unregistered tool name: refuse, nothing runs (17.3).
      this.ctx.budget.chargeToolCall();
      this.ctx.trace.record("tool_denied", { agent: this.node.name, tool: tc.name });
      return {
        status: "error",
        error: { code: ErrorCode.PERMISSION, message: `There is no tool named "${tc.name}". Available tools: ${[...tools.keys()].join(", ") || "none"}. Nothing ran.` },
      };
    }
    return tool.invoke(tc.arguments, this.ctx, { callId: tc.id, agentName: this.node.name });
  }
}

export class FrontAgentRun extends AgentRun {
  constructor(opts, { text, history }) {
    super(opts);
    this.text = text;
    this.history = history;
  }
  priorMessages() {
    return this.history?.toMessages() ?? [];
  }
  userContent() {
    return this.text;
  }
}

export class SubAgentRun extends AgentRun {
  constructor(opts, args) {
    super(opts);
    this.args = args;
  }
  userContent() {
    return subAgentUserContent(this.args);
  }
}

export class PeerFrontAgentRun extends AgentRun {
  constructor(opts, request) {
    super(opts);
    this.request = request;
  }
  userContent() {
    return String(this.request ?? "");
  }
}

/** Owns the provider, tool factory and output validator; creates runs. */
export class AgentExecutor {
  constructor({ getProvider, settings = {}, validator = new OutputValidator(), maxRepairs = 1 }) {
    this.getProvider = getProvider;
    this.settings = { temperature: 0, seed: 7, maxTokens: 700, ...settings };
    this.validator = validator;
    this.maxRepairs = maxRepairs;
    this.toolFactory = null; // injected by the runtime facade (breaks the construction cycle)
  }

  async callModel({ messages, tools, ctx, agent }) {
    const provider = this.getProvider();
    ctx.bus?.emit("activity", { kind: "model", provider: provider.label, model: provider.model, agent });
    const span = ctx.trace.span("model_call", { agent, provider: provider.id, model: provider.model });
    try {
      const res = await provider.complete({ messages, tools, settings: this.settings, signal: ctx.signal, deadlineMs: ctx.budget.remainingMs() });
      ctx.budget.addCost(res.costUsd ?? 0);
      span.end({
        status: "ok",
        tokensIn: res.usage?.input,
        tokensOut: res.usage?.output,
        cachedTokens: res.usage?.cached || undefined,
        fromCache: res.fromCache || undefined,
        costUsd: res.costUsd !== undefined ? Number(res.costUsd.toFixed(6)) : undefined,
        toolCalls: res.toolCalls?.map((t) => t.name),
      });
      return res;
    } catch (err) {
      span.end({ status: "error", code: err.code });
      if (err instanceof AgenticError) err.fromProvider = true;
      throw err;
    }
  }

  runFront(network, text, history, ctx) {
    return new FrontAgentRun({ executor: this, node: network.frontMan, network, ctx }, { text, history }).execute();
  }
  runSubAgent(node, network, args, ctx) {
    return new SubAgentRun({ executor: this, node, network, ctx: ctx.child() }, args).execute();
  }
  runPeerFront(network, request, ctx) {
    return new PeerFrontAgentRun({ executor: this, node: network.frontMan, network, ctx }, request).execute();
  }
}

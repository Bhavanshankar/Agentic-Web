// Execution limits (spec §3.1 "Bound execution", FR-RUN-006, NFR-PER-003).
// Every request gets a fresh ExecutionBudget. Agents, sub-agents and peers share
// it, so a peer cannot escape the caller's limits.
import { AgenticError, ErrorCode } from "../core/errors.js";

export const DEFAULT_LIMITS = Object.freeze({
  maxDepth: 4, // composition depth: front agent = 0, sub-agent = 1, peer front = 2, ...
  maxAgentInvocations: 12,
  maxModelCalls: 24,
  maxToolCalls: 30,
  maxRemoteCalls: 3, // peer networks + MCP servers per request
  maxStepsPerAgent: 6, // model turns inside one agent before it must answer
  maxElapsedMs: 120_000,
  maxCostUsd: 0.05, // per visitor request, estimated
  maxHistoryTurns: 8,
});

/** Runtime-defined ceilings: networks may lower limits but never exceed these. */
export const HARD_MAX = Object.freeze({
  maxDepth: 8,
  maxAgentInvocations: 40,
  maxModelCalls: 60,
  maxToolCalls: 80,
  maxRemoteCalls: 8,
  maxStepsPerAgent: 12,
  maxElapsedMs: 300_000,
  maxCostUsd: 1,
  maxHistoryTurns: 20,
});

export function resolveLimits(...layers) {
  const out = { ...DEFAULT_LIMITS };
  for (const layer of layers) {
    for (const [k, v] of Object.entries(layer ?? {})) {
      if (k in HARD_MAX && typeof v === "number" && Number.isFinite(v) && v >= 0) out[k] = Math.min(v, HARD_MAX[k]);
    }
  }
  return Object.freeze(out);
}

export class ExecutionBudget {
  constructor(limits = {}, { now = () => Date.now() } = {}) {
    this.limits = resolveLimits(limits);
    this.now = now;
    this.startedAt = now();
    this.counters = { agentInvocations: 0, modelCalls: 0, toolCalls: 0, remoteCalls: 0 };
    this.costUsd = 0;
  }

  #fail(what, code = ErrorCode.BUDGET) {
    throw new AgenticError(code, `Request stopped: the ${what} limit was reached.`, { details: { limit: what, counters: { ...this.counters } } });
  }

  elapsedMs() {
    return this.now() - this.startedAt;
  }
  remainingMs() {
    return Math.max(0, this.limits.maxElapsedMs - this.elapsedMs());
  }
  checkDeadline() {
    if (this.elapsedMs() > this.limits.maxElapsedMs) this.#fail(`time (${Math.round(this.limits.maxElapsedMs / 1000)} s)`, ErrorCode.TIMEOUT);
  }
  chargeAgentInvocation(depth) {
    this.checkDeadline();
    if (depth > this.limits.maxDepth) this.#fail(`composition depth (${this.limits.maxDepth})`);
    if (++this.counters.agentInvocations > this.limits.maxAgentInvocations) this.#fail(`agent invocation (${this.limits.maxAgentInvocations})`);
  }
  chargeModelCall() {
    this.checkDeadline();
    if (this.costUsd >= this.limits.maxCostUsd) this.#fail(`cost ($${this.limits.maxCostUsd})`);
    if (++this.counters.modelCalls > this.limits.maxModelCalls) this.#fail(`model call (${this.limits.maxModelCalls})`);
  }
  chargeToolCall() {
    this.checkDeadline();
    if (++this.counters.toolCalls > this.limits.maxToolCalls) this.#fail(`tool call (${this.limits.maxToolCalls})`);
  }
  chargeRemoteCall() {
    if (++this.counters.remoteCalls > this.limits.maxRemoteCalls) this.#fail(`remote call (${this.limits.maxRemoteCalls})`);
  }
  addCost(usd) {
    this.costUsd += Number.isFinite(usd) ? usd : 0;
  }
  snapshot() {
    return { ...this.counters, costUsd: Number(this.costUsd.toFixed(6)), elapsedMs: this.elapsedMs(), limits: this.limits };
  }
}

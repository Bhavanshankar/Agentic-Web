// Per-request execution context shared by every agent, tool and peer involved in
// answering ONE visitor message. Child contexts share the budget, trace, facts,
// receipts and widgets, but get their own depth, composition chain and filtered
// private context (sly_data).
import { FactLedger } from "../harness/output-validator.js";

export class RunContext {
  constructor({
    budget,
    trace,
    bus,
    facts = new FactLedger(),
    receipts = [],
    widgets = [],
    provenance = [],
    depth = 0,
    chain = [],
    slyData = {},
    signal = undefined,
    isPeer = false,
    originalRequest = "",
  }) {
    Object.assign(this, { budget, trace, bus, facts, receipts, widgets, provenance, depth, chain, slyData, signal, isPeer, originalRequest });
    Object.freeze(this.chain);
  }

  child({ depth = this.depth + 1, chain = this.chain, slyData = this.slyData, isPeer = this.isPeer } = {}) {
    return new RunContext({
      budget: this.budget,
      trace: this.trace,
      bus: this.bus,
      facts: this.facts,
      receipts: this.receipts,
      widgets: this.widgets,
      provenance: this.provenance,
      signal: this.signal,
      depth,
      chain: [...chain],
      slyData,
      isPeer,
      originalRequest: this.originalRequest,
    });
  }
}

/** Private context is deny-by-default across networks: only named fields pass (spec §2.1, §5). */
export function filterSlyData(slyData, allowedFields = []) {
  const out = {};
  for (const f of allowedFields) if (Object.hasOwn(slyData ?? {}, f)) out[f] = slyData[f];
  return out;
}

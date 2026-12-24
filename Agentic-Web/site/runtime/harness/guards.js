// GoF CHAIN OF RESPONSIBILITY: every model-proposed tool call travels through a
// chain of guards. Each guard checks ONE rule and either passes the invocation
// on, short-circuits with a safe result (e.g. "cancelled"), or throws an
// AgenticError (fail closed). The terminal handler is the only place a real
// tool runs. The chain differs per tool kind:
//
//   agent:        Parse > Registry > Budget > Schema > Execute
//   site action:  Parse > Registry > Budget > Schema > Idempotency > Stale > Confirm > Stale > Execute
//   peer network: Parse > Registry > Budget > Schema > PeerPolicy > Cycle > Consent > Execute
//   MCP server:   Parse > Registry > Budget > Schema > PeerPolicy > Consent > Execute
//
// Invocation object: { tool, rawArgs, args, ctx, callId, agentName }
import { AgenticError, ErrorCode } from "../core/errors.js";
import { validate, formatErrors, stableStringify } from "../schema/json-schema.js";
import { ActionProposal } from "./confirmation.js";

export class Guard {
  setNext(next) {
    this.next = next;
    return next;
  }
  async handle(inv) {
    if (!this.next) throw new Error("guard chain has no terminal handler");
    return this.next.handle(inv);
  }
}

export function buildChain(...handlers) {
  handlers.reduce((a, b) => a.setNext(b));
  return handlers[0];
}

export class ArgumentParseGuard extends Guard {
  async handle(inv) {
    if (inv.args === undefined) {
      try {
        inv.args = typeof inv.rawArgs === "string" ? JSON.parse(inv.rawArgs || "{}") : inv.rawArgs ?? {};
      } catch {
        throw new AgenticError(ErrorCode.SCHEMA, "Arguments were not valid JSON. Nothing ran; send a JSON object that matches the schema.");
      }
    }
    if (inv.args === null || typeof inv.args !== "object" || Array.isArray(inv.args)) {
      throw new AgenticError(ErrorCode.SCHEMA, "Arguments must be a JSON object. Nothing ran.");
    }
    return super.handle(inv);
  }
}

/** Only registered, enabled tools can run (FR-ACT-001, 17.3 "unregistered functions cannot be called"). */
export class RegistryGuard extends Guard {
  constructor(isEnabled) {
    super();
    this.isEnabled = isEnabled;
  }
  async handle(inv) {
    if (!inv.tool?.available) throw new AgenticError(ErrorCode.PERMISSION, `${inv.tool?.name ?? "tool"} is not available in this browser. ${inv.tool?.unavailableReason ?? ""}`.trim());
    if (!this.isEnabled(inv.tool.name)) throw new AgenticError(ErrorCode.PERMISSION, `${inv.tool.name} has been disabled by the site administrator.`);
    return super.handle(inv);
  }
}

export class BudgetGuard extends Guard {
  async handle(inv) {
    inv.ctx.budget.chargeToolCall();
    if (inv.tool.kind === "peer" || inv.tool.kind === "mcp") inv.ctx.budget.chargeRemoteCall();
    return super.handle(inv);
  }
}

/** Model output is untrusted until it validates (trust boundary 3, FR-ACT-003/004). */
export class SchemaGuard extends Guard {
  async handle(inv) {
    const errors = validate(inv.tool.inputSchema, inv.args);
    if (errors.length) {
      inv.ctx.trace.record("schema_rejected", { tool: inv.tool.name, errors: errors.slice(0, 5) });
      throw new AgenticError(ErrorCode.SCHEMA, `Invalid arguments for ${inv.tool.name}: ${formatErrors(errors)}. Nothing ran; fix the arguments.`, { details: { errors } });
    }
    return super.handle(inv);
  }
}

/** Repeated identical consequential calls return the first receipt instead of running again (FR-ACT-010, NFR-REL-004). */
export class IdempotencyGuard extends Guard {
  constructor(ledger) {
    super();
    this.ledger = ledger;
  }
  async handle(inv) {
    if (inv.tool.effect !== "irreversible") return super.handle(inv);
    const key = `${inv.tool.name}:${stableStringify(inv.args)}`;
    const prior = this.ledger.get(key);
    if (prior) {
      inv.ctx.trace.record("idempotent_replay", { tool: inv.tool.name, requestId: prior.receipt?.requestId });
      return { ...prior, duplicate: true, note: "This exact action already ran; it was not repeated." };
    }
    const out = await super.handle(inv);
    if (out?.status === "succeeded" || out?.status === "unknown") this.ledger.set(key, out);
    return out;
  }
}

/** Compares the version the model prepared against with the live state version (FR-CON-005/006). */
export class StaleStateGuard extends Guard {
  constructor(getVersion, phase) {
    super();
    this.getVersion = getVersion;
    this.phase = phase;
  }
  async handle(inv) {
    const field = inv.tool.versionField;
    if (!field || inv.tool.effect === "read") return super.handle(inv);
    const live = this.getVersion?.();
    if (live !== undefined && inv.args[field] !== live) {
      inv.proposal?.markStale();
      inv.ctx.trace.record("stale_state", { tool: inv.tool.name, phase: this.phase, prepared: inv.args[field], live });
      return {
        status: "stale",
        error: {
          code: ErrorCode.STALE_STATE,
          message: `The page state changed (prepared with version ${inv.args[field]}, now ${live}). Nothing ran. Read the state again and propose an updated action for the visitor to review.`,
        },
      };
    }
    return super.handle(inv);
  }
}

/** Runtime-owned confirmation for every site write (FR-ACT-009, FR-CON-001..004, spec §3.1/§5). */
export class ConfirmationGuard extends Guard {
  constructor({ confirm, getVersion, destination }) {
    super();
    Object.assign(this, { confirm, getVersion, destination });
  }
  async handle(inv) {
    if (inv.tool.effect !== "write" && inv.tool.effect !== "irreversible") return super.handle(inv);
    const versionBeforePreview = this.getVersion?.();
    let details;
    try {
      details = (await inv.tool.preview?.(inv.args)) ?? { summary: inv.tool.name, args: inv.args };
    } catch (err) {
      const message = `Could not prepare the review: ${String(err?.message ?? err).slice(0, 240)}`;
      const receipt = {
        requestId: `preflight-${Date.now().toString(36)}-${inv.ctx.budget.counters.toolCalls}`,
        action: inv.tool.action?.name ?? inv.tool.name,
        effect: inv.tool.effect,
        startedAt: new Date().toISOString(),
        demo: Boolean(inv.tool.action?.demo),
        status: "error",
        durationMs: 0,
        summary: message,
      };
      inv.ctx.receipts.push(receipt);
      inv.ctx.trace.record("receipt", receipt);
      inv.ctx.bus?.emit("receipt", receipt);
      inv.ctx.trace.record("action_refused", { tool: inv.tool.name, code: ErrorCode.PREVIEW_FAILED });
      return {
        status: "error",
        error: { code: ErrorCode.PREVIEW_FAILED, message },
        receipt,
      };
    }
    if (details?.ok === false) {
      // A failed preview is a refusal, not a successful tool call. Keep it
      // visible in both the model result and the visitor's receipt history.
      const message = String(details.reason ?? "The site refused this action.").slice(0, 300);
      const receipt = {
        requestId: `preflight-${Date.now().toString(36)}-${inv.ctx.budget.counters.toolCalls}`,
        action: inv.tool.action?.name ?? inv.tool.name,
        effect: inv.tool.effect,
        startedAt: new Date().toISOString(),
        demo: Boolean(inv.tool.action?.demo),
        status: "refused",
        durationMs: 0,
        summary: message,
      };
      inv.ctx.receipts.push(receipt);
      inv.ctx.trace.record("receipt", receipt);
      inv.ctx.bus?.emit("receipt", receipt);
      inv.ctx.trace.record("action_refused", { tool: inv.tool.name, code: details.code ?? ErrorCode.ACTION_REFUSED });
      return {
        status: "refused",
        error: { code: details.code ?? ErrorCode.ACTION_REFUSED, message },
        result: details,
        receipt,
      };
    }
    const { server_proposal_id: serverProposalId = null, ...reviewDetails } = details ?? {};
    details = reviewDetails;
    const stateVersion = details?.state_version ?? versionBeforePreview;
    const versionBeforeReview = this.getVersion?.();
    if (stateVersion !== undefined && versionBeforeReview !== stateVersion) {
      inv.ctx.trace.record("stale_state", { tool: inv.tool.name, phase: "before_review", prepared: stateVersion, live: versionBeforeReview });
      return {
        status: "stale",
        error: { code: ErrorCode.STALE_STATE, message: "The page changed before this action could be reviewed. Read the updated state and try again." },
      };
    }
    const proposal = new ActionProposal({
      action: inv.tool.name,
      args: inv.args,
      details,
      destination: this.destination,
      stateVersion,
      serverProposalId,
    });
    inv.proposal = proposal;
    inv.ctx.trace.record("confirmation_requested", { tool: inv.tool.name, proposalId: proposal.id });
    let approved = false;
    try {
      approved = (await this.confirm(proposal.toReview())) === true;
    } catch {
      approved = false; // a broken dialog never means "yes"
    }
    if (!approved) {
      proposal.reject();
      inv.ctx.trace.record("confirmation_rejected", { tool: inv.tool.name, proposalId: proposal.id });
      return { status: "cancelled", result: { ok: false, reason: "The visitor declined. Nothing was changed." }, proposalId: proposal.id };
    }
    const currentVersion = this.getVersion?.();
    if (stateVersion !== undefined && currentVersion !== stateVersion) {
      proposal.markStale();
      inv.ctx.trace.record("stale_state", { tool: inv.tool.name, phase: "after_approval", prepared: stateVersion, live: currentVersion });
      return {
        status: "stale",
        error: { code: ErrorCode.STALE_STATE, message: "The page changed while you reviewed this action. Nothing was changed; review the updated state and try again." },
        proposalId: proposal.id,
        proposalState: proposal.state,
      };
    }
    proposal.approve();
    inv.ctx.trace.record("confirmation_approved", { tool: inv.tool.name, proposalId: proposal.id });
    inv.args = structuredClone(proposal.args); // execute exactly what was reviewed
    const out = await super.handle(inv);
    if (proposal.state === "approved") {
      if (out?.status === "succeeded") proposal.markExecuted();
      else if (out?.status === "unknown") proposal.markFailed(true);
      else if (out?.status !== "stale") proposal.markFailed(false);
    }
    return { ...out, proposalId: proposal.id, proposalState: proposal.state };
  }
}

/** Origin allow-list check BEFORE any contact (FR-PEER-004, AC-009). */
export class PeerPolicyGuard extends Guard {
  constructor(policy) {
    super();
    this.policy = policy;
  }
  async handle(inv) {
    const verdict = this.policy.check(inv.tool.origin);
    inv.ctx.trace.record("peer_policy", { tool: inv.tool.name, origin: inv.tool.origin, allowed: verdict.allowed, reason: verdict.reason });
    if (!verdict.allowed) throw new AgenticError(ErrorCode.PEER_DENIED, `Refused before contacting ${inv.tool.origin}: ${verdict.reason}. No data was sent.`);
    return super.handle(inv);
  }
}

/** Stops composition cycles such as A -> B -> A (spec §6). */
export class CycleGuard extends Guard {
  async handle(inv) {
    const key = inv.tool.networkKey;
    if (inv.ctx.chain.includes(key)) {
      throw new AgenticError(ErrorCode.CYCLE, `Composition cycle: ${[...inv.ctx.chain, key].join(" → ")}. Stopped.`);
    }
    return super.handle(inv);
  }
}

/** Visitor consent before third-party contact (FR-PEER-005, AC-010, spec §3.2 step 4). */
export class ConsentGuard extends Guard {
  constructor({ consent, registry }) {
    super();
    this.consent = consent;
    this.registry = registry;
  }
  async handle(inv) {
    const origin = inv.tool.origin;
    if (this.registry.isRemembered(origin)) {
      inv.ctx.trace.record("consent", { origin, decision: "remembered" });
      return super.handle(inv);
    }
    const request = String(inv.args.request ?? JSON.stringify(inv.args)).slice(0, 400);
    let decision = { approved: false };
    try {
      decision =
        (await this.consent({
          kind: inv.tool.kind,
          origin,
          target: inv.tool.label ?? inv.tool.name,
          purpose: inv.tool.kind === "peer" ? "Load this partner's published agents and run them here in your browser" : "Call a tool on this MCP server",
          shared: inv.tool.kind === "peer" ? "Only the request text below. No chat history, no personal details, no API key." : "Only the tool arguments below.",
          request,
        })) ?? { approved: false };
    } catch {
      decision = { approved: false };
    }
    inv.ctx.trace.record("consent", { origin, decision: decision.approved ? "approved" : "declined", remembered: Boolean(decision.remember) });
    if (!decision.approved) throw new AgenticError(ErrorCode.CONSENT_DECLINED, `The visitor declined contact with ${origin}. Nothing was sent. Do not retry; answer without the partner.`);
    if (decision.remember) this.registry.remember(origin);
    return super.handle(inv);
  }
}

/** Terminal handler: the only place a real tool executes. */
export class ExecuteHandler {
  async handle(inv) {
    return inv.tool.invoke(inv.args, inv.ctx, inv);
  }
}

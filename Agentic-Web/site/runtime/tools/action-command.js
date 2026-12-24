// GoF COMMAND: a site-action invocation as an object. It carries the validated
// arguments and a request id, executes the site-owned handler exactly once, and
// produces a structured receipt (FR-ACT-005, FR-UI-006, spec §5 "User-owned writes").
//
// Outcome reporting follows spec §3.1:
//  - handler returned            -> "succeeded" or "refused" (result.ok === false)
//  - handler threw               -> "error" (nothing is claimed)
//  - timeout during a write      -> "unknown" (it may have happened; NEVER retried)
import { AgenticError, ErrorCode } from "../core/errors.js";
import { redact } from "../core/redact.js";

let requestSeq = 0;
const newRequestId = () => `req-${Date.now().toString(36)}-${(++requestSeq).toString(36)}`;
const now = () => globalThis.performance?.now?.() ?? Date.now();

export class ActionCommand {
  constructor(action, args, { timeoutMs = 10_000, requestId = newRequestId(), proposalId = null, serverProposalId = null } = {}) {
    this.action = action;
    this.args = structuredClone(args);
    this.timeoutMs = timeoutMs;
    this.requestId = requestId;
    this.proposalId = proposalId;
    this.serverProposalId = serverProposalId;
  }

  async execute() {
    const startedAt = new Date().toISOString();
    const t0 = now();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new AgenticError(ErrorCode.TIMEOUT, "site action timed out")), this.timeoutMs);
    });
    const base = {
      requestId: this.requestId,
      proposalId: this.proposalId,
      action: this.action.name,
      effect: this.action.effect,
      startedAt,
      demo: Boolean(this.action.demo),
    };
    try {
      const result = await Promise.race([Promise.resolve().then(() => this.action.execute(
        structuredClone(this.args),
        { proposalId: this.serverProposalId },
      )), timeout]);
      const refused = result && typeof result === "object" && result.ok === false;
      const receipt = { ...base, status: refused ? "refused" : "succeeded", durationMs: Math.round(now() - t0), summary: result?.summary ?? null };
      return {
        status: refused ? "refused" : "succeeded",
        ...(refused ? { error: { code: result.code ?? ErrorCode.ACTION_REFUSED, message: String(result.reason ?? "The site refused this action.").slice(0, 300) } } : {}),
        result: redact(result ?? { ok: true }),
        receipt,
      };
    } catch (err) {
      const timedOut = err instanceof AgenticError && err.code === ErrorCode.TIMEOUT;
      if (timedOut && this.action.effect !== "read") {
        const receipt = { ...base, status: "unknown", durationMs: Math.round(now() - t0) };
        return {
          status: "unknown",
          error: { code: ErrorCode.UNKNOWN_OUTCOME, message: "The site did not answer in time. The change may or may not have happened — check the page. It will not be retried." },
          receipt,
        };
      }
      const receipt = { ...base, status: "error", durationMs: Math.round(now() - t0) };
      return { status: "error", error: { code: timedOut ? ErrorCode.TIMEOUT : ErrorCode.TOOL, message: String(err?.message ?? err).slice(0, 300) }, receipt };
    } finally {
      clearTimeout(timer);
    }
  }
}

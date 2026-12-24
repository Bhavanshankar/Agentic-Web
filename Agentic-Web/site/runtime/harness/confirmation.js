// GoF STATE: the life cycle of a consequential action proposal.
//
//   awaiting_approval --approve--> approved --executed--> executed
//          |                          |------stale----> stale
//          |                          `------failed---> failed / unknown
//          `---------reject---------> rejected
//
// Each state object decides which transitions are legal, so it is impossible to,
// for example, execute a rejected proposal or approve one twice (FR-CON-003,
// FR-CON-007: a confirmation authorizes exactly one proposal, never "future" ones).
import { AgenticError, ErrorCode } from "../core/errors.js";

class ProposalState {
  get name() {
    throw new Error("abstract");
  }
  get terminal() {
    return false;
  }
  #illegal(p, t) {
    throw new AgenticError(ErrorCode.PERMISSION, `Proposal ${p.id} cannot be ${t} while ${this.name}.`);
  }
  approve(p) {
    this.#illegal(p, "approved");
  }
  reject(p) {
    this.#illegal(p, "rejected");
  }
  markStale(p) {
    this.#illegal(p, "marked stale");
  }
  markExecuted(p) {
    this.#illegal(p, "executed");
  }
  markFailed(p) {
    this.#illegal(p, "failed");
  }
}

class AwaitingApproval extends ProposalState {
  get name() {
    return "awaiting_approval";
  }
  approve(p) {
    p.setState(new Approved());
  }
  reject(p) {
    p.setState(new Rejected());
  }
  markStale(p) {
    p.setState(new Stale());
  }
}
class Approved extends ProposalState {
  get name() {
    return "approved";
  }
  markStale(p) {
    p.setState(new Stale());
  }
  markExecuted(p) {
    p.setState(new Executed());
  }
  markFailed(p, unknown) {
    p.setState(unknown ? new UnknownOutcome() : new Failed());
  }
}
class Terminal extends ProposalState {
  get terminal() {
    return true;
  }
}
class Rejected extends Terminal {
  get name() {
    return "rejected";
  }
}
class Stale extends Terminal {
  get name() {
    return "stale";
  }
}
class Executed extends Terminal {
  get name() {
    return "executed";
  }
}
class Failed extends Terminal {
  get name() {
    return "failed";
  }
}
class UnknownOutcome extends Terminal {
  get name() {
    return "unknown";
  }
}

let proposalSeq = 0;
const newId = () => `prop-${Date.now().toString(36)}-${(++proposalSeq).toString(36)}`;

function cloneAndFreeze(value) {
  const copy = structuredClone(value);
  const freeze = (item) => {
    if (!item || typeof item !== "object" || Object.isFrozen(item)) return item;
    for (const child of Object.values(item)) freeze(child);
    return Object.freeze(item);
  };
  return freeze(copy);
}

export class ActionProposal {
  #state = new AwaitingApproval();
  constructor({ action, args, details, destination, stateVersion, serverProposalId = null }) {
    this.id = newId();
    this.action = action;
    this.args = cloneAndFreeze(args); // immutable arguments that will run if this proposal is approved
    this.details = cloneAndFreeze(details ?? {});
    this.destination = destination;
    this.stateVersion = stateVersion;
    // Private handoff for the server-side one-use action proposal. This value
    // is intentionally omitted from toReview() so it never enters the dialog.
    this.serverProposalId = serverProposalId;
    this.createdAt = new Date().toISOString();
    this.history = [{ state: this.#state.name, at: this.createdAt }];
  }
  get state() {
    return this.#state.name;
  }
  get terminal() {
    return this.#state.terminal;
  }
  setState(s) {
    this.#state = s;
    this.history.push({ state: s.name, at: new Date().toISOString() });
  }
  approve() {
    this.#state.approve(this);
  }
  reject() {
    this.#state.reject(this);
  }
  markStale() {
    this.#state.markStale(this);
  }
  markExecuted() {
    this.#state.markExecuted(this);
  }
  markFailed(unknown = false) {
    this.#state.markFailed(this, unknown);
  }
  /** What the confirmation dialog shows (FR-CON-002). */
  toReview() {
    return {
      id: this.id,
      action: this.action,
      destination: this.destination,
      details: structuredClone(this.details),
      // The review UI receives a detached copy. Mutating it cannot modify the
      // frozen arguments bound to this proposal.
      args: structuredClone(this.args),
      stateVersion: this.stateVersion,
    };
  }
}

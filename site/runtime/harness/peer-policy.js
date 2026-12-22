// Peer-origin policy (FR-PEER-003/004, NFR-SEC-006, spec §3.2) and the
// session-scoped consent registry (spec §5 "Consent before contact").

export class PeerPolicy {
  constructor({ mode = "closed", allowed = [], deny = [], selfOrigin = null } = {}) {
    this.mode = mode === "open" ? "open" : "closed";
    this.allowed = new Set(allowed);
    this.deny = new Set(deny);
    this.selfOrigin = selfOrigin;
    this.disabled = new Set(); // admin kill-switch per origin (FR-ADM-005)
  }

  static fromManifest(manifest, selfOrigin) {
    return new PeerPolicy({
      mode: manifest?.peer_policy?.mode ?? "closed",
      allowed: manifest?.allowed_peers ?? [],
      deny: manifest?.peer_policy?.deny_origins ?? [],
      selfOrigin,
    });
  }

  /** @returns {{allowed: boolean, reason: string}} */
  check(origin) {
    if (this.disabled.has(origin)) return { allowed: false, reason: `${origin} has been disabled by the site administrator` };
    if (this.deny.has(origin)) return { allowed: false, reason: `${origin} is on this site's deny list` };
    if (origin === this.selfOrigin) return { allowed: true, reason: "same site" };
    if (this.mode === "open") return { allowed: true, reason: "peer policy is open" };
    if (this.allowed.has(origin)) return { allowed: true, reason: "origin is in allowed_peers" };
    return { allowed: false, reason: `${origin} is not in this site's allowed_peers (peer policy is closed)` };
  }

  describe() {
    return { mode: this.mode, allowed: [...this.allowed], deny: [...this.deny], disabled: [...this.disabled] };
  }
}

/** Remembered approvals are scoped to the destination origin for this session only. */
export class ConsentRegistry {
  #approved = new Set();
  isRemembered(origin) {
    return this.#approved.has(origin);
  }
  remember(origin) {
    this.#approved.add(origin);
  }
  forgetAll() {
    this.#approved.clear();
  }
  list() {
    return [...this.#approved];
  }
}

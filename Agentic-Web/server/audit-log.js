import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const ALLOWED_ACTIONS = new Set(["add_to_cart", "update_cart", "place_demo_order"]);
const ALLOWED_REASONS = new Set(["STALE_STATE", "BUSINESS_RULE"]);
const EFFECT = Object.freeze({ add_to_cart: "write", update_cart: "write", place_demo_order: "irreversible" });

/**
 * Small append-only JSONL audit sink for the hackathon Node host.
 * Only server-created metadata is accepted; request payloads never reach this API.
 */
export class AuditLog {
  #tail = Promise.resolve();
  #key;

  #enqueue(operation) {
    const next = this.#tail.then(operation);
    this.#tail = next.catch(() => {});
    return next;
  }

  constructor({ directory, retentionDays = 90, clock = () => new Date() }) {
    this.directory = path.resolve(directory);
    this.file = path.join(this.directory, "audit.jsonl");
    this.keyFile = path.join(this.directory, ".session-hmac-key");
    this.retentionDays = Math.max(1, Math.min(365, Number(retentionDays) || 90));
    this.clock = clock;
  }

  async init() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    try {
      this.#key = await readFile(this.keyFile);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      this.#key = randomBytes(32);
      try {
        await writeFile(this.keyFile, this.#key, { flag: "wx", mode: 0o600 });
      } catch (writeError) {
        if (writeError.code !== "EEXIST") throw writeError;
        this.#key = await readFile(this.keyFile);
      }
    }
    if (this.#key.length !== 32) throw new Error("Audit session key must be 32 bytes.");
    if (process.platform !== "win32") {
      await chmod(this.directory, 0o700);
      await chmod(this.keyFile, 0o600);
    }
    await this.prune();
  }

  sessionRef(sessionId) {
    return createHmac("sha256", this.#key).update(String(sessionId)).digest("hex").slice(0, 24);
  }

  async record({ sessionId, channel, action, outcome, stateVersion, durationMs, reasonCode = undefined }) {
    if (!ALLOWED_ACTIONS.has(action)) throw new Error("Audit action is not allowed.");
    if (!["assistant_proposal", "site_control", "checkout_form"].includes(channel)) throw new Error("Audit channel is not allowed.");
    if (!["accepted", "refused"].includes(outcome)) throw new Error("Audit outcome is not allowed.");
    const entry = {
      schema_version: 1,
      event_id: randomUUID(),
      occurred_at: this.clock().toISOString(),
      session_ref: this.sessionRef(sessionId),
      channel,
      action,
      effect: EFFECT[action],
      outcome,
      state_version: Number.isSafeInteger(stateVersion) ? stateVersion : null,
      duration_ms: Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : null,
      ...(ALLOWED_REASONS.has(reasonCode) ? { reason_code: reasonCode } : {}),
    };
    const line = `${JSON.stringify(entry)}\n`;
    await this.#enqueue(async () => {
      const handle = await open(this.file, "a", 0o600);
      try {
        if (process.platform !== "win32") await chmod(this.file, 0o600);
        await handle.write(line, null, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
    });
    return entry;
  }

  async prune() {
    return this.#enqueue(async () => {
      let text;
      try {
        text = await readFile(this.file, "utf8");
      } catch (error) {
        if (error.code === "ENOENT") return;
        throw error;
      }
      const cutoff = this.clock().getTime() - this.retentionDays * 24 * 60 * 60 * 1000;
      const kept = text.split(/\r?\n/).filter((line) => {
        if (!line) return false;
        try {
          const timestamp = Date.parse(JSON.parse(line).occurred_at);
          return Number.isFinite(timestamp) && timestamp >= cutoff;
        } catch {
          return false;
        }
      });
      const temp = path.join(this.directory, `.audit-prune-${process.pid}-${randomUUID()}.tmp`);
      await writeFile(temp, kept.length ? `${kept.join("\n")}\n` : "", { mode: 0o600 });
      await rename(temp, this.file);
      if (process.platform !== "win32") await chmod(this.file, 0o600);
    });
  }
}

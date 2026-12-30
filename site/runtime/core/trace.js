// Observable execution log (spec §5 "Observable execution", FR-RUN-008, NFR-PER-005).
// Every entry is redacted before it is stored or published.
import { redact } from "./redact.js";

const now = () => globalThis.performance?.now?.() ?? Date.now();

export class Trace {
  constructor(bus, { limit = 600 } = {}) {
    this.bus = bus;
    this.limit = limit;
    this.entries = [];
    this.seq = 0;
  }

  record(type, data = {}) {
    const entry = { seq: ++this.seq, ts: new Date().toISOString(), type, ...redact(data) };
    this.entries.push(entry);
    if (this.entries.length > this.limit) this.entries.shift();
    this.bus?.emit("trace", entry);
    return entry;
  }

  /** Start a timed span; call `.end(extra)` to record it with `durationMs`. */
  span(type, data = {}) {
    const start = now();
    this.bus?.emit("span-start", { type, ...redact(data) });
    return {
      end: (extra = {}) => this.record(type, { ...data, ...extra, durationMs: Math.round(now() - start) }),
    };
  }

  snapshot() {
    return this.entries.map((e) => ({ ...e }));
  }

  clear() {
    this.entries = [];
  }
}

// Bounded conversation history (spec §3.1 "bounded conversation history").
// Only the front agent sees history; sub-agents and peers get the delegated
// request only (minimum context, FR-GRD-004 / NFR-PRI-002). Old turns drop off,
// which also caps cost and limits long-conversation drift.

export class Conversation {
  constructor({ maxTurns = 8, maxCharsPerMessage = 1500 } = {}) {
    this.maxTurns = maxTurns;
    this.maxChars = maxCharsPerMessage;
    this.turns = [];
  }
  add(user, assistant) {
    this.turns.push({ user: String(user).slice(0, this.maxChars), assistant: String(assistant).slice(0, this.maxChars) });
    while (this.turns.length > this.maxTurns) this.turns.shift();
  }
  toMessages() {
    return this.turns.flatMap((t) => [
      { role: "user", content: t.user },
      { role: "assistant", content: t.assistant },
    ]);
  }
  clear() {
    this.turns = [];
  }
  get length() {
    return this.turns.length;
  }
}

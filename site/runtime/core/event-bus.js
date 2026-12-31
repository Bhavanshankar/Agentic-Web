// GoF OBSERVER (Subject side).
// The runtime publishes what it is doing (trace entries, usage, state of pending
// actions); the UI, the diagnostics panel and the eval harness subscribe.
// Listeners are isolated: a failing listener can never break agent execution.

export class EventBus {
  #listeners = new Map();

  /** Subscribe to `type` ("*" receives everything). Returns an unsubscribe function. */
  on(type, listener) {
    if (!this.#listeners.has(type)) this.#listeners.set(type, new Set());
    this.#listeners.get(type).add(listener);
    return () => this.#listeners.get(type)?.delete(listener);
  }

  emit(type, payload) {
    for (const key of [type, "*"]) {
      for (const listener of this.#listeners.get(key) ?? []) {
        try {
          listener(payload, type);
        } catch (err) {
          // Observers must not be able to break the subject.
          console.warn("[agentic-runtime] listener failed:", err?.message ?? err);
        }
      }
    }
  }
}

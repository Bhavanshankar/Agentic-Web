// GoF OBSERVER (subject) + MEMENTO.
//
// StateStore is the single source of truth for the page's mutable state (cart,
// orders). The visible UI and the agent actions both change state only through
// transaction(); every committed change bumps `version` (FR-GRD-006) and
// notifies subscribers, so agent changes appear on the page immediately (FR-ACT-006).
//
// MEMENTO: transaction() snapshots the state first and restores the snapshot if
// the mutation throws, so a failed action never leaves a partial state (NFR-REL-001).

class StateMemento {
  #snapshot;
  #version;
  constructor(state, version) {
    this.#snapshot = structuredClone(state);
    this.#version = version;
  }
  restoreInto(store) {
    store._restore(structuredClone(this.#snapshot), this.#version);
  }
}

export class StateStore {
  #state;
  #version = 1;
  #listeners = new Set();

  constructor(initial = { cart: [], orders: [] }) {
    this.#state = structuredClone(initial);
  }

  get version() {
    return this.#version;
  }

  /** Deep copy so callers can never mutate the store directly. */
  getState() {
    return structuredClone(this.#state);
  }

  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  createMemento() {
    return new StateMemento(this.#state, this.#version);
  }

  _restore(state, version) {
    this.#state = state;
    this.#version = version;
  }

  /**
   * Run `mutator(draft)`; commit and bump the version only if it returns
   * something other than `false` and does not throw.
   */
  transaction(mutator, reason = "update") {
    const memento = this.createMemento();
    const draft = structuredClone(this.#state);
    let result;
    try {
      result = mutator(draft);
    } catch (err) {
      memento.restoreInto(this);
      throw err;
    }
    if (result === false) return false;
    this.#state = draft;
    this.#version += 1;
    for (const l of this.#listeners) {
      try {
        l(this.getState(), { version: this.#version, reason });
      } catch (err) {
        console.warn("state listener failed", err);
      }
    }
    return true;
  }
}

// Site action registry (FR-ACT-001/002/008, spec §1.2 "Site action").
// A site registers each operation with: name, description, effect, inputSchema,
// execute(args) and optionally preview(args) for the confirmation dialog.
// Only names listed in agent-manifest.json `actions.agentTools` are exposed.
import { AgenticError, ErrorCode } from "../core/errors.js";
import { checkSchemaDefinition } from "../schema/json-schema.js";
import { NAME_RE } from "../network/definition-validator.js";

export const EFFECTS = Object.freeze({
  read: "read-only",
  write: "state change (requires confirmation)",
  irreversible: "consequential (requires confirmation)",
});

export class ActionRegistry {
  #actions = new Map();
  #getVersion = null;

  constructor({ exposed = null } = {}) {
    this.exposed = exposed ? new Set(exposed) : null;
    this.disabled = new Set(); // admin kill-switch (FR-ADM-005)
  }

  register(def) {
    if (!def || typeof def !== "object") throw new AgenticError(ErrorCode.PERMISSION, "Action definition must be an object");
    if (!NAME_RE.test(def.name ?? "")) throw new AgenticError(ErrorCode.PERMISSION, `Invalid action name "${def.name}"`);
    if (!(def.effect in EFFECTS)) throw new AgenticError(ErrorCode.PERMISSION, `Action ${def.name}: effect must be read, write or irreversible`);
    if (typeof def.execute !== "function") throw new AgenticError(ErrorCode.PERMISSION, `Action ${def.name}: execute must be a function`);
    if (typeof def.description !== "string" || !def.description.trim()) throw new AgenticError(ErrorCode.PERMISSION, `Action ${def.name}: description required`);
    const schemaErrors = checkSchemaDefinition(def.inputSchema ?? null);
    if (schemaErrors.length || def.inputSchema?.type !== "object") {
      throw new AgenticError(ErrorCode.SCHEMA, `Action ${def.name}: inputSchema must be an object JSON Schema (${schemaErrors.join("; ")})`);
    }
    if (def.effect === "irreversible" && typeof def.preview !== "function") {
      throw new AgenticError(ErrorCode.PERMISSION, `Action ${def.name}: consequential actions must provide preview() for the review dialog`);
    }
    if (this.#actions.has(def.name)) throw new AgenticError(ErrorCode.PERMISSION, `Action ${def.name} is already registered`);
    this.#actions.set(def.name, Object.freeze({ ...def }));
    return this;
  }

  /** The site tells the runtime how to read its current state version (FR-GRD-006). */
  setStateVersionProvider(fn) {
    this.#getVersion = fn;
  }
  stateVersion() {
    return this.#getVersion?.();
  }

  get(name) {
    if (this.exposed && !this.exposed.has(name)) return undefined;
    return this.#actions.get(name);
  }
  names() {
    return [...this.#actions.keys()].filter((n) => !this.exposed || this.exposed.has(n));
  }
  list() {
    return this.names().map((n) => {
      const a = this.#actions.get(n);
      return { name: n, effect: a.effect, description: a.description, enabled: !this.disabled.has(n) };
    });
  }
}

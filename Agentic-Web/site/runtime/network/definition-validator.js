// Structural validation of agent-manifest.json and resolved .network.json files.
// Runs before any model call (spec §3.1 "Parse and validate") and is reused by
// tools/validate.mjs so deployment checks and runtime checks are identical.
import { checkSchemaDefinition } from "../schema/json-schema.js";
import { containsSecret } from "../core/redact.js";

export const NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
export const SITE_ACTION_PREFIX = "website_";
export const BUILTIN_TOOLS = new Set(["render_form"]);

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const LOCAL_PATH_RE = /(file:\/\/|\b[A-Za-z]:\\|\/home\/[a-z]|\/Users\/[A-Za-z]|\\\\[A-Za-z0-9_.-]+\\)/;
const ENV_RE = /(\$\{[^}]*\}|process\.env|%[A-Z_]{3,}%)/;
const UNRESOLVED_PLACEHOLDER_RE = /\{[a-z][a-z0-9_]{1,40}\}/;
const FORBIDDEN_EXECUTABLE_KEYS = new Set(["class", "include", "code", "script", "toolbox_module"]);

export function isHttpUrl(s) {
  if (typeof s !== "string") return false;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function isOrigin(s) {
  if (!isHttpUrl(s)) return false;
  return new URL(s).origin === s;
}

/** Visit every string in a JSON value with its JSON path. */
export function walkStrings(value, fn, path = "$") {
  if (typeof value === "string") fn(value, path);
  else if (Array.isArray(value)) value.forEach((v, i) => walkStrings(v, fn, `${path}[${i}]`));
  else if (isPlainObject(value)) for (const [k, v] of Object.entries(value)) walkStrings(v, fn, `${path}.${k}`);
}

function walkKeys(value, fn, path = "$") {
  if (Array.isArray(value)) value.forEach((v, i) => walkKeys(v, fn, `${path}[${i}]`));
  else if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      fn(k, v, `${path}.${k}`);
      walkKeys(v, fn, `${path}.${k}`);
    }
  }
}

/** Checks shared by every public artifact: secrets, local paths, env substitutions. */
export function scanPublicArtifact(json, label) {
  const errors = [];
  walkStrings(json, (s, path) => {
    if (containsSecret(s)) errors.push(`${label} ${path}: looks like a credential or secret (FR-NET-012)`);
    if (LOCAL_PATH_RE.test(s)) errors.push(`${label} ${path}: contains a machine-local path (FR-NET-011)`);
    if (ENV_RE.test(s)) errors.push(`${label} ${path}: contains an unresolved environment substitution (FR-NET-010/011)`);
  });
  walkKeys(json, (k, v, path) => {
    if (/^(api[-_]?key|secret|password|authorization|token)$/i.test(k) && typeof v === "string" && v.trim()) {
      errors.push(`${label} ${path}: a credential field has a value (FR-NET-012)`);
    }
  });
  return errors;
}

/** Classify an entry of an agent's `tools` list. */
export function classifyToolRef(ref, { agentNames, links = {} }) {
  if (isPlainObject(ref)) {
    if (isHttpUrl(ref.url)) return { kind: "mcp", url: ref.url, allowedTools: Array.isArray(ref.tools) ? ref.tools : null };
    return { kind: "invalid", reason: "object tool references must be MCP descriptors with an http(s) url" };
  }
  if (typeof ref !== "string" || !ref.trim()) return { kind: "invalid", reason: "tool reference must be a non-empty string or MCP descriptor" };
  if (agentNames.has(ref)) return { kind: "agent", name: ref };
  if (ref.startsWith(SITE_ACTION_PREFIX)) return { kind: "site_action", actionName: ref.slice(SITE_ACTION_PREFIX.length) };
  if (BUILTIN_TOOLS.has(ref)) return { kind: "builtin", name: ref };
  if (isHttpUrl(ref)) return { kind: "peer", url: ref };
  if (typeof links[ref] === "string" && isHttpUrl(links[ref])) return { kind: "peer", url: links[ref], symbol: ref };
  return { kind: "invalid", reason: `"${ref}" is not a local agent, website_ action, builtin, URL or linked name` };
}

/**
 * Validate a resolved network definition.
 * @param {object} def parsed .network.json
 * @param {object} opts { frontMan, actionNames (array|null), links, allowMissingActions }
 * @returns {{errors: string[], warnings: string[]}}
 */
export function validateNetworkDefinition(def, opts = {}) {
  const errors = [];
  const warnings = [];
  const { frontMan, actionNames = null, links = {}, allowMissingActions = false } = opts;

  if (!isPlainObject(def)) return { errors: ["network definition must be a JSON object"], warnings };
  if (!isPlainObject(def.metadata) || typeof def.metadata.description !== "string" || !def.metadata.description.trim()) {
    errors.push("metadata.description is required (FR-NET-003)");
  }
  if (!Array.isArray(def.tools) || def.tools.length === 0) {
    errors.push("top-level tools must be a non-empty array of agents (FR-NET-004)");
    return { errors, warnings };
  }

  walkKeys(def, (k, _v, path) => {
    if (FORBIDDEN_EXECUTABLE_KEYS.has(k)) errors.push(`${path}: executable or include definitions are not supported in the portable profile (FR-NET-002/010)`);
  });
  errors.push(...scanPublicArtifact(def, "network"));

  const names = new Set();
  for (const [i, agent] of def.tools.entries()) {
    const where = `tools[${i}]`;
    if (!isPlainObject(agent)) {
      errors.push(`${where} must be an object`);
      continue;
    }
    if (typeof agent.name !== "string" || !NAME_RE.test(agent.name)) errors.push(`${where}.name must match ${NAME_RE} (FR-NET-005)`);
    else if (names.has(agent.name)) errors.push(`${where}.name "${agent.name}" is duplicated (FR-NET-005)`);
    else names.add(agent.name);
  }

  for (const [i, agent] of def.tools.entries()) {
    if (!isPlainObject(agent)) continue;
    const where = `agent "${agent.name ?? i}"`;
    if (!isPlainObject(agent.function) || typeof agent.function.description !== "string" || !agent.function.description.trim()) {
      errors.push(`${where}: function.description is required (FR-NET-006)`);
    }
    const params = agent.function?.parameters;
    if (params === undefined) errors.push(`${where}: function.parameters JSON Schema is required (FR-NET-007)`);
    else {
      for (const e of checkSchemaDefinition(params, "function.parameters")) errors.push(`${where}: ${e}`);
      if (params.type !== "object") errors.push(`${where}: function.parameters.type must be "object"`);
    }
    if (typeof agent.instructions !== "string" || !agent.instructions.trim()) errors.push(`${where}: instructions are required (FR-NET-008)`);
    else if (UNRESOLVED_PLACEHOLDER_RE.test(agent.instructions)) {
      errors.push(`${where}: instructions contain an unresolved substitution "${agent.instructions.match(UNRESOLVED_PLACEHOLDER_RE)[0]}" (FR-NET-010)`);
    }
    if (!Array.isArray(agent.tools)) {
      errors.push(`${where}: tools must be an array, empty when the agent calls nothing (FR-NET-009)`);
      continue;
    }
    for (const ref of agent.tools) {
      const c = classifyToolRef(ref, { agentNames: names, links });
      if (c.kind === "invalid") errors.push(`${where}: ${c.reason}`);
      if (c.kind === "agent" && c.name === agent.name) errors.push(`${where}: an agent cannot list itself as a tool`);
      if (c.kind === "site_action" && Array.isArray(actionNames) && !actionNames.includes(c.actionName)) {
        const msg = `${where}: website_${c.actionName} is not declared in agent-manifest.json actions.agentTools (FR-MAN-005)`;
        allowMissingActions ? warnings.push(msg) : errors.push(msg);
      }
      if (c.kind === "peer") {
        const segs = new URL(c.url).pathname.split("/").filter(Boolean);
        if (!segs.length || !NAME_RE.test(segs[segs.length - 1])) errors.push(`${where}: peer URL ${c.url} must end with a network name (FR-PEER-002)`);
      }
    }
    if (agent.allow !== undefined && !isPlainObject(agent.allow)) errors.push(`${where}: allow must be an object`);
  }

  if (frontMan !== undefined) {
    if (!names.has(frontMan)) errors.push(`front agent "${frontMan}" is not defined in the network (FR-MAN-003)`);
    else {
      // Reachability check: unreachable agents are suspicious but legal.
      const byName = new Map(def.tools.filter(isPlainObject).map((a) => [a.name, a]));
      const seen = new Set([frontMan]);
      const queue = [frontMan];
      while (queue.length) {
        const a = byName.get(queue.shift());
        for (const ref of a?.tools ?? []) if (typeof ref === "string" && byName.has(ref) && !seen.has(ref)) seen.add(ref) && queue.push(ref);
      }
      for (const n of names) if (!seen.has(n)) warnings.push(`agent "${n}" is not reachable from the front agent`);
    }
  }
  return { errors, warnings };
}

/** Validate an agent-manifest.json (FR-MAN-001..007, spec §3.3). */
export function validateManifest(m) {
  const errors = [];
  const warnings = [];
  if (!isPlainObject(m)) return { errors: ["manifest must be a JSON object"], warnings };
  if (!Array.isArray(m.networks) || m.networks.length === 0) errors.push("networks must be a non-empty array (FR-MAN-002)");
  const names = new Set();
  for (const [i, n] of (m.networks ?? []).entries()) {
    const where = `networks[${i}]`;
    if (!isPlainObject(n)) {
      errors.push(`${where} must be an object`);
      continue;
    }
    if (typeof n.name !== "string" || !NAME_RE.test(n.name)) errors.push(`${where}.name must match ${NAME_RE} (FR-MAN-002)`);
    else if (names.has(n.name)) errors.push(`${where}.name "${n.name}" is duplicated`);
    else names.add(n.name);
    if (typeof n.front_man !== "string" || !NAME_RE.test(n.front_man)) errors.push(`${where}.front_man is required (FR-MAN-003)`);
    if (typeof n.hocon !== "string" || !n.hocon.trim()) errors.push(`${where}.hocon must reference the network definition (FR-MAN-004)`);
  }
  if (m.peer_policy !== undefined) {
    if (!isPlainObject(m.peer_policy) || !["closed", "open"].includes(m.peer_policy.mode)) errors.push('peer_policy.mode must be "closed" or "open" (FR-MAN-006)');
    for (const o of m.peer_policy?.deny_origins ?? []) if (!isOrigin(o)) errors.push(`peer_policy.deny_origins entry "${o}" is not an origin`);
  }
  if (m.allowed_peers !== undefined) {
    if (!Array.isArray(m.allowed_peers)) errors.push("allowed_peers must be an array of origins");
    else for (const o of m.allowed_peers) if (!isOrigin(o)) errors.push(`allowed_peers entry "${o}" is not an origin like https://example.com`);
  }
  if (m.actions !== undefined) {
    if (!isPlainObject(m.actions)) errors.push("actions must be an object");
    else {
      if (typeof m.actions.module !== "string") errors.push("actions.module must name the action module (FR-MAN-005)");
      if (!Array.isArray(m.actions.agentTools) || m.actions.agentTools.some((t) => typeof t !== "string" || !NAME_RE.test(t))) {
        errors.push("actions.agentTools must be an array of action names (FR-MAN-005)");
      }
    }
  }
  if (m.profile === undefined && m.version === undefined) warnings.push("manifest has no profile/version metadata (FR-MAN-007)");
  errors.push(...scanPublicArtifact(m, "manifest"));
  return { errors, warnings };
}

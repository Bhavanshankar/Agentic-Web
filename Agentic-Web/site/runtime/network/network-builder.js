// GoF BUILDER: assembles a validated NetworkModel (a Composite tree) from a raw,
// untrusted .network.json document in explicit steps. build() refuses to produce
// a model from an invalid definition (fail closed, spec §5).
import { AgenticError, ErrorCode } from "../core/errors.js";
import { validateNetworkDefinition, classifyToolRef } from "./definition-validator.js";
import { AgentNode, SiteActionRef, PeerNetworkRef, McpServerRef, BuiltinToolRef, NetworkModel } from "./network-model.js";

const sanitizeToolName = (s) => s.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60);

export class NetworkBuilder {
  #def;
  #name = null;
  #frontMan = null;
  #origin = null;
  #base = null;
  #actionNames = null;
  #links = {};
  #allowMissingActions = false;
  #entry = null;
  #warnings = [];

  constructor(definition) {
    this.#def = definition;
  }
  withName(name) {
    this.#name = name;
    return this;
  }
  withFrontMan(frontMan) {
    this.#frontMan = frontMan;
    return this;
  }
  withLocation(base) {
    const u = new URL(base);
    this.#origin = u.origin;
    this.#base = u.href.endsWith("/") ? u.href : `${u.href}/`;
    return this;
  }
  /** Names of site actions registered in THIS browser. `null` skips the check. */
  withActionNames(names) {
    this.#actionNames = names;
    return this;
  }
  /** Peer networks may name their own site's actions; those are unavailable to callers (FR-PEER-007). */
  allowMissingActions(flag = true) {
    this.#allowMissingActions = flag;
    return this;
  }
  withLinks(links) {
    this.#links = links ?? {};
    return this;
  }
  withManifestEntry(entry) {
    this.#entry = entry;
    return this;
  }
  get warnings() {
    return this.#warnings;
  }

  build() {
    const def = this.#def;
    const { errors, warnings } = validateNetworkDefinition(def, {
      frontMan: this.#frontMan,
      actionNames: this.#actionNames,
      links: this.#links,
      allowMissingActions: this.#allowMissingActions,
    });
    this.#warnings = warnings;
    if (errors.length) {
      throw new AgenticError(ErrorCode.NETWORK_INVALID, `Network "${this.#name}" failed validation: ${errors.slice(0, 6).join("; ")}`, {
        details: { errors, warnings },
      });
    }

    const agentNames = new Set(def.tools.map((a) => a.name));
    const agents = new Map();
    for (const a of def.tools) {
      agents.set(
        a.name,
        new AgentNode({
          name: a.name,
          description: a.function.description,
          parameters: a.function.parameters,
          instructions: a.instructions,
          llmConfig: { ...(def.llm_config ?? {}), ...(a.llm_config ?? {}) },
          allow: a.allow ?? {},
          networkName: this.#name,
        }),
      );
    }

    for (const a of def.tools) {
      const node = agents.get(a.name);
      const used = new Set();
      const unique = (n) => {
        let candidate = sanitizeToolName(n);
        let i = 2;
        while (used.has(candidate) || (agentNames.has(candidate) && candidate !== n)) candidate = `${sanitizeToolName(n)}_${i++}`;
        used.add(candidate);
        return candidate;
      };
      for (const ref of a.tools) {
        const c = classifyToolRef(ref, { agentNames, links: this.#links });
        switch (c.kind) {
          case "agent":
            used.add(c.name);
            node.add(agents.get(c.name));
            break;
          case "site_action":
            used.add(`website_${c.actionName}`);
            node.add(new SiteActionRef({ actionName: c.actionName }));
            break;
          case "builtin":
            used.add(c.name);
            node.add(new BuiltinToolRef({ name: c.name }));
            break;
          case "peer": {
            const segs = new URL(c.url).pathname.split("/").filter(Boolean);
            const label = def.link_labels?.[c.url];
            node.add(new PeerNetworkRef({ url: c.url, toolName: unique(segs[segs.length - 1]), label }));
            break;
          }
          case "mcp":
            node.add(new McpServerRef({ url: c.url, allowedTools: c.allowedTools, toolName: unique(`mcp_${new URL(c.url).hostname}`) }));
            break;
          default:
            throw new AgenticError(ErrorCode.NETWORK_INVALID, `Unsupported tool reference in ${a.name}`);
        }
      }
    }

    return new NetworkModel({
      name: this.#name,
      description: def.metadata.description,
      frontMan: agents.get(this.#frontMan),
      agents,
      origin: this.#origin,
      base: this.#base,
      definition: Object.freeze(structuredClone(def)),
      maxSteps: Number.isInteger(def.max_steps) ? def.max_steps : undefined,
      entry: this.#entry,
    });
  }
}

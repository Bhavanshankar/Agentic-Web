// GoF COMPOSITE + VISITOR.
//
// COMPOSITE: an agent network is a tree. An AgentNode (composite) holds children
// that are either other AgentNodes or leaves: SiteActionRef, PeerNetworkRef,
// McpServerRef and BuiltinToolRef. The executor treats every child uniformly as
// "something callable with a name, description and input schema".
//
// VISITOR: operations over the tree live in visitor classes instead of being
// scattered through the node classes:
//   - ModelToolSchemaVisitor: builds the model-visible function schema per child.
//   - InventoryVisitor: produces the human-readable inventory for diagnostics.

export class NetworkComponent {
  constructor({ name, description = "", parameters = { type: "object", properties: {} } }) {
    this.name = name;
    this.description = description;
    this.parameters = parameters;
  }
  get kind() {
    throw new Error("abstract");
  }
  accept(_visitor) {
    throw new Error("abstract");
  }
}

export class AgentNode extends NetworkComponent {
  constructor({ name, description, parameters, instructions, llmConfig = {}, allow = {}, networkName }) {
    super({ name, description, parameters });
    this.instructions = instructions;
    this.llmConfig = llmConfig;
    this.allow = allow;
    this.networkName = networkName;
    this.children = [];
  }
  get kind() {
    return "agent";
  }
  add(child) {
    this.children.push(child);
    return this;
  }
  accept(visitor) {
    return visitor.visitAgent(this);
  }
}

export class SiteActionRef extends NetworkComponent {
  constructor({ actionName }) {
    super({ name: `website_${actionName}` });
    this.actionName = actionName;
  }
  get kind() {
    return "site_action";
  }
  accept(visitor) {
    return visitor.visitSiteAction(this);
  }
}

export class PeerNetworkRef extends NetworkComponent {
  constructor({ url, toolName, label }) {
    const u = new URL(url);
    const segs = u.pathname.split("/").filter(Boolean);
    const networkName = segs.pop();
    super({
      name: toolName,
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["request"],
        properties: {
          request: {
            type: "string",
            minLength: 3,
            maxLength: 400,
            description: "A short, self-contained question for the partner site. No names, emails, phone numbers or addresses.",
          },
        },
      },
    });
    this.url = `${u.origin}/${[...segs, networkName].join("/")}`;
    this.origin = u.origin;
    this.base = `${u.origin}/${segs.length ? segs.join("/") + "/" : ""}`;
    this.networkName = networkName;
    this.label = label ?? networkName;
  }
  get kind() {
    return "peer";
  }
  accept(visitor) {
    return visitor.visitPeer(this);
  }
}

export class McpServerRef extends NetworkComponent {
  constructor({ url, allowedTools, toolName }) {
    super({
      name: toolName,
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["tool", "arguments"],
        properties: {
          tool: allowedTools?.length ? { type: "string", enum: allowedTools } : { type: "string", maxLength: 64 },
          arguments: { type: "object" },
        },
      },
    });
    this.url = url;
    this.origin = new URL(url).origin;
    this.allowedTools = allowedTools;
  }
  get kind() {
    return "mcp";
  }
  accept(visitor) {
    return visitor.visitMcp(this);
  }
}

export const RENDER_FORM_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["title", "fields"],
  properties: {
    title: { type: "string", maxLength: 80 },
    purpose: { type: "string", maxLength: 200 },
    fields: {
      type: "array",
      minItems: 1,
      maxItems: 6,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "label", "type"],
        properties: {
          id: { type: "string", pattern: "^[a-z][a-z0-9_]{0,30}$" },
          label: { type: "string", maxLength: 60 },
          type: { type: "string", enum: ["text", "choice", "textarea"] },
          options: { type: "array", maxItems: 8, items: { type: "string", maxLength: 40 } },
          required: { type: "boolean" },
        },
      },
    },
  },
});

export class BuiltinToolRef extends NetworkComponent {
  constructor({ name }) {
    super({
      name,
      description:
        "Show the visitor a small form to collect missing details (for example name, pickup or delivery, address). " +
        "This only collects information; it never places an order. After calling it, reply briefly and wait for the visitor.",
      parameters: RENDER_FORM_SCHEMA,
    });
  }
  get kind() {
    return "builtin";
  }
  accept(visitor) {
    return visitor.visitBuiltin(this);
  }
}

/** A loaded, validated, immutable network. */
export class NetworkModel {
  constructor({ name, description, frontMan, agents, origin, base, definition, hash = null, maxSteps, entry }) {
    Object.assign(this, { name, description, frontMan, agents, origin, base, definition, hash, maxSteps, entry });
  }
  get key() {
    return `${this.base}${this.name}`;
  }
  inventory() {
    const v = new InventoryVisitor();
    return [...this.agents.values()].map((a) => a.accept(v));
  }
}

const fn = (name, description, parameters) => ({ type: "function", function: { name, description: description.slice(0, 1000), parameters } });

export class ModelToolSchemaVisitor {
  constructor({ actionRegistry }) {
    this.actionRegistry = actionRegistry;
  }
  visitAgent(agent) {
    return fn(agent.name, `[agent] ${agent.description}`, agent.parameters);
  }
  visitSiteAction(ref) {
    const action = this.actionRegistry?.get(ref.actionName);
    if (!action) {
      return fn(ref.name, "[unavailable website action] This action is not available in this browser.", { type: "object", properties: {} });
    }
    const effectNote =
      action.effect === "irreversible"
        ? " [consequential: the browser asks the visitor to confirm before it runs]"
        : action.effect === "write"
          ? " [changes the page state]"
          : " [read-only]";
    return fn(ref.name, `${action.description}${effectNote}`, action.inputSchema);
  }
  visitPeer(ref) {
    return fn(
      ref.name,
      `[partner website] Ask the "${ref.networkName}" agent network published by ${ref.origin}. ` +
        "The visitor is asked for consent first. Partners give information only; they cannot place orders here.",
      ref.parameters,
    );
  }
  visitMcp(ref) {
    return fn(ref.name, `[MCP server ${ref.origin}] Call a tool on this MCP server. The visitor is asked for consent first.`, ref.parameters);
  }
  visitBuiltin(ref) {
    return fn(ref.name, ref.description, ref.parameters);
  }
}

export class InventoryVisitor {
  visitAgent(agent) {
    return { kind: "agent", name: agent.name, description: agent.description, tools: agent.children.map((c) => ({ kind: c.kind, name: c.name })) };
  }
  visitSiteAction(ref) {
    return { kind: "site_action", name: ref.name };
  }
  visitPeer(ref) {
    return { kind: "peer", name: ref.name, url: ref.url };
  }
  visitMcp(ref) {
    return { kind: "mcp", name: ref.name, url: ref.url };
  }
  visitBuiltin(ref) {
    return { kind: "builtin", name: ref.name };
  }
}

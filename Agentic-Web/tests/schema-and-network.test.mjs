import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { validate, checkSchemaDefinition, stableStringify } from "../site/runtime/schema/json-schema.js";
import { validateNetworkDefinition, validateManifest } from "../site/runtime/network/definition-validator.js";
import { NetworkBuilder } from "../site/runtime/network/network-builder.js";
import { NetworkLoader, parseNetworkUrl } from "../site/runtime/network/network-loader.js";
import { resolveNetwork } from "../build/build-networks.mjs";

const params = { type: "object", properties: { request: { type: "string" } }, required: ["request"] };
const agent = (name, tools = [], extra = {}) => ({ name, function: { description: `${name} desc`, parameters: params }, instructions: "Do things.", tools, ...extra });
const net = (...agents) => ({ metadata: { description: "test" }, tools: agents });

test("JSON Schema: types, enums, ranges, required, additionalProperties", () => {
  const s = { type: "object", additionalProperties: false, required: ["id", "qty"], properties: { id: { type: "string", enum: ["a", "b"] }, qty: { type: "integer", minimum: 1, maximum: 20 } } };
  assert.equal(validate(s, { id: "a", qty: 2 }).length, 0);
  assert.ok(validate(s, { id: "c", qty: 2 })[0].message.includes("one of"));
  assert.ok(validate(s, { id: "a", qty: 2.5 }).some((e) => e.message.includes("integer")));
  assert.ok(validate(s, { id: "a", qty: 0 }).some((e) => e.message.includes(">=")));
  assert.ok(validate(s, { id: "a" }).some((e) => e.path === "$.qty" && e.message === "is required"));
  assert.ok(validate(s, { id: "a", qty: 1, extra: 1 }).some((e) => e.message.includes("not an allowed")));
  assert.ok(validate({ type: "array", items: { type: "string" }, maxItems: 1 }, ["a", 1]).length >= 2);
  assert.equal(validate({ type: "string", pattern: "^[a-z]+$" }, "abc").length, 0);
  assert.equal(validate({ type: ["string", "null"] }, null).length, 0);
});

test("JSON Schema definitions are checked", () => {
  assert.deepEqual(checkSchemaDefinition({ type: "object", properties: { a: { type: "string" } }, required: ["a"] }), []);
  assert.ok(checkSchemaDefinition({ type: "obj" }).length);
  assert.ok(checkSchemaDefinition({ type: "object", properties: {}, required: ["missing"] }).length);
  assert.ok(checkSchemaDefinition({ type: "string", pattern: "(" }).length);
});

test("stableStringify is key-order independent", () => {
  assert.equal(stableStringify({ b: 1, a: [2, { d: 1, c: 2 }] }), stableStringify({ a: [2, { c: 2, d: 1 }], b: 1 }));
});

test("network validator accepts a valid two-agent network", () => {
  const r = validateNetworkDefinition(net(agent("front", ["helper"]), agent("helper")), { frontMan: "front" });
  assert.deepEqual(r.errors, []);
});

test("network validator rejects each class of defect (FR-NET-002..012)", () => {
  const cases = [
    [net(agent("a"), agent("a")), "duplicated"],
    [{ tools: [agent("a")] }, "metadata.description"],
    [net({ ...agent("a"), function: { parameters: params } }), "function.description"],
    [net({ ...agent("a"), function: { description: "x" } }), "function.parameters"],
    [net({ ...agent("a"), instructions: "" }), "instructions"],
    [net({ ...agent("a"), tools: undefined }), "tools must be an array"],
    [net({ ...agent("a"), instructions: "Hello {site_name}" }), "unresolved substitution"],
    [net({ ...agent("a"), instructions: "Use ${API_KEY}" }), "environment substitution"],
    [net({ ...agent("a"), instructions: "see C:\\Users\\me\\x" }), "machine-local path"],
    [net({ ...agent("a"), instructions: "key sk-abcdefghijklmnopqrstuvwxyz123456" }), "credential"],
    [net(agent("a", ["nope"])), "is not a local agent"],
    [net(agent("a", ["a"])), "cannot list itself"],
    [net({ ...agent("a"), class: "evil.Module" }), "executable"],
    [net(agent("a", ["https://peer.example/"])), "network name"],
  ];
  for (const [def, needle] of cases) {
    const { errors } = validateNetworkDefinition(def, { frontMan: "a" });
    assert.ok(errors.some((e) => e.includes(needle)), `expected "${needle}" in ${JSON.stringify(errors)}`);
  }
  assert.ok(validateNetworkDefinition(net(agent("a")), { frontMan: "zzz" }).errors.some((e) => e.includes("front agent")));
  assert.ok(validateNetworkDefinition(net(agent("a", ["website_x"])), { frontMan: "a", actionNames: ["y"] }).errors.some((e) => e.includes("agentTools")));
});

test("manifest validator enforces networks, front_man, hocon, peer policy and secrets", () => {
  assert.deepEqual(validateManifest({ version: "1", networks: [{ name: "n", front_man: "f", hocon: "./n.network.json" }], peer_policy: { mode: "closed" }, allowed_peers: ["https://a.example"] }).errors, []);
  assert.ok(validateManifest({ networks: [] }).errors.length);
  assert.ok(validateManifest({ networks: [{ name: "n", front_man: "f", hocon: "x" }], peer_policy: { mode: "maybe" } }).errors.length);
  assert.ok(validateManifest({ networks: [{ name: "n", front_man: "f", hocon: "x" }], allowed_peers: ["https://a.example/path"] }).errors.length);
  assert.ok(validateManifest({ networks: [{ name: "n", front_man: "f", hocon: "x" }], llm_router: { api_key: "abc" } }).errors.some((e) => e.includes("credential")));
});

test("builder produces a Composite tree with typed children", () => {
  const def = net(agent("front", ["helper", "website_read", "render_form", "https://peer.example/agents/events", { url: "https://mcp.example/mcp", tools: ["search"] }]), agent("helper"));
  const model = new NetworkBuilder(def).withName("n").withFrontMan("front").withLocation("https://site.example/").withActionNames(["read"]).build();
  const kinds = model.frontMan.children.map((c) => c.kind);
  assert.deepEqual(kinds, ["agent", "site_action", "builtin", "peer", "mcp"]);
  const peer = model.frontMan.children[3];
  assert.equal(peer.origin, "https://peer.example");
  assert.equal(peer.networkName, "events");
  assert.equal(peer.url, "https://peer.example/agents/events");
  assert.equal(model.key, "https://site.example/n");
  assert.equal(model.inventory()[0].tools.length, 5);
});

test("peer network URL parsing follows spec §3.2", () => {
  assert.deepEqual(parseNetworkUrl("https://peer.example/agents/transit"), { origin: "https://peer.example", base: "https://peer.example/agents/", networkName: "transit", url: "https://peer.example/agents/transit" });
  assert.throws(() => parseNetworkUrl("ftp://x.example/n"));
  assert.throws(() => parseNetworkUrl("https://user:pw@x.example/n"));
  assert.throws(() => parseNetworkUrl("https://x.example/"));
});

test("peer network definition and optional links load concurrently", async () => {
  let linksStartedResolve;
  const linksStarted = new Promise((resolve) => { linksStartedResolve = resolve; });
  const hoconWaitsForLinks = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("links fetch did not start alongside the network definition")), 250);
    linksStarted.then(() => { clearTimeout(timer); resolve(); });
  });
  const fetchFn = async (url) => {
    if (new URL(url).pathname.endsWith("/links.json")) {
      linksStartedResolve();
      return new Response(JSON.stringify({ networks: { events: {} } }), { status: 200 });
    }
    await hoconWaitsForLinks;
    return new Response(JSON.stringify(net(agent("front"))), { status: 200 });
  };
  const loader = new NetworkLoader({ fetchFn, timeoutMs: 1000 });
  const manifest = { networks: [{ name: "events", front_man: "front", hocon: "events.network.json" }] };
  const loaded = await loader.loadNetwork({ base: "https://peer.example/agents/", networkName: "events", manifest, expectOrigin: "https://peer.example" });
  assert.equal(loaded.model.frontMan.name, "front");
});

test("build step resolves replacement strings and drops commondefs (FR-NET-010)", async () => {
  const src = JSON.parse(await readFile(new URL("../agents/lumen_lane_bakery.source.json", import.meta.url), "utf8"));
  const out = resolveNetwork(src);
  assert.equal(out.commondefs, undefined);
  assert.ok(!JSON.stringify(out).includes("{site_name}"));
  assert.ok(out.tools[0].instructions.includes("Lumen Lane Bakery"));
  const published = JSON.parse(await readFile(new URL("../site/lumen_lane_bakery.network.json", import.meta.url), "utf8"));
  assert.deepEqual(published, out, "published network must equal a fresh build (run npm run build)");
});

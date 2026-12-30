import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { OpenAICompatibleProvider, isReasoningModel, assertSafeBaseUrl } from "../site/runtime/llm/openai-compatible-provider.js";
import { ProviderFactory } from "../site/runtime/llm/provider-factory.js";
import { ErrorCode } from "../site/runtime/core/errors.js";

const KEY = ["sk", "unit", "Q".repeat(28)].join("-");
const reply = (status, body) => async () => new Response(JSON.stringify(body), { status });

test("request body is deterministic for chat models and correct for reasoning models", () => {
  const p = new OpenAICompatibleProvider({ baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", apiKey: KEY });
  const b = p.buildBody({ messages: [], tools: [{ type: "function", function: { name: "x", parameters: {} } }], settings: { temperature: 0, seed: 7 } });
  assert.equal(b.temperature, 0);
  assert.equal(b.seed, 7);
  assert.equal(b.parallel_tool_calls, false);
  const r = new OpenAICompatibleProvider({ baseUrl: "https://api.openai.com/v1", model: "gpt-5-mini", apiKey: KEY }).buildBody({ messages: [], settings: {} });
  assert.equal(r.temperature, undefined);
  assert.ok(r.max_completion_tokens > 0);
  assert.ok(isReasoningModel("o4-mini") && isReasoningModel("openai/gpt-5-nano") && !isReasoningModel("gpt-4.1-mini"));
});

test("provider URLs must be HTTPS (or loopback), without credentials or query", () => {
  assert.throws(() => assertSafeBaseUrl("http://api.example.com/v1"));
  assert.throws(() => assertSafeBaseUrl("https://u:p@api.example.com/v1"));
  assert.throws(() => assertSafeBaseUrl("https://api.example.com/v1?key=1"));
  assert.equal(assertSafeBaseUrl("http://127.0.0.1:4000/v1/"), "http://127.0.0.1:4000/v1");
});

test("HTTP errors map to actionable codes without leaking the key", async () => {
  const mk = (fetchFn) => new OpenAICompatibleProvider({ baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", apiKey: KEY, fetchFn });
  await assert.rejects(mk(reply(401, { error: { message: `bad key ${KEY}` } })).complete({ messages: [] }), (e) => e.code === ErrorCode.PROVIDER_AUTH && !e.message.includes(KEY));
  await assert.rejects(mk(reply(429, { error: { message: "slow down" } })).complete({ messages: [] }), (e) => e.code === ErrorCode.RATE_LIMIT && e.retryable);
  await assert.rejects(mk(reply(429, { error: { code: "insufficient_quota", message: "no credit" } })).complete({ messages: [] }), (e) => e.code === ErrorCode.RATE_LIMIT && !e.retryable);
  await assert.rejects(mk(async () => Promise.reject(new TypeError("Failed to fetch"))).complete({ messages: [] }), (e) => e.code === ErrorCode.CORS);
  await assert.rejects(new OpenAICompatibleProvider({ baseUrl: "https://api.openai.com/v1", model: "m" }).complete({ messages: [] }), (e) => e.code === ErrorCode.MISSING_KEY);
});

test("tool calls are adapted to the internal format", async () => {
  const p = new OpenAICompatibleProvider({
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    apiKey: KEY,
    fetchFn: reply(200, { choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "menu_expert", arguments: '{"request":"x"}' } }] } }], usage: { prompt_tokens: 10, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 4 } } }),
  });
  const r = await p.complete({ messages: [] });
  assert.deepEqual(r.toolCalls, [{ id: "c1", name: "menu_expert", arguments: '{"request":"x"}' }]);
  assert.deepEqual(r.usage, { input: 10, output: 2, cached: 4 });
});

test("provider text function calls run only when the tool was offered", async () => {
  const tools = [{ type: "function", function: { name: "event_calendar", parameters: { type: "object" } } }];
  const make = (content) => new OpenAICompatibleProvider({
    baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", apiKey: KEY,
    fetchFn: reply(200, { choices: [{ message: { content } }] }),
  });
  const valid = await make('<function=event_calendar>{"request":"this weekend in Riverbend"}').complete({ messages: [], tools });
  assert.equal(valid.content, null);
  assert.deepEqual(valid.toolCalls, [{ id: "text_call_event_calendar", name: "event_calendar", arguments: '{"request":"this weekend in Riverbend"}' }]);
  const denied = await make('<function=website_register_for_event>{"event":"Winter Market"}').complete({ messages: [], tools });
  assert.deepEqual(denied.toolCalls, []);
  assert.doesNotMatch(denied.content, /<function=/);
});

test("factory builds the decorated stack and never exposes the key in describe()", () => {
  const p = ProviderFactory.create({ provider: "openai", model: "gpt-4o-mini", apiKey: KEY });
  assert.ok(!JSON.stringify(p.describe()).includes(KEY));
  assert.equal(p.describe().model, "gpt-4o-mini");
  assert.equal(ProviderFactory.create({ provider: "demo" }).isSimulated, true);
  assert.throws(() => ProviderFactory.create({ provider: "nope" }));
});

test("dev server: security headers, CORS only on public artifacts, traversal blocked", async (t) => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const SITE_PORT = 18080 + Math.floor(Math.random() * 500);
  const PEER_PORT = SITE_PORT + 1000;
  const child = spawn(process.execPath, [path.join(root, "server.mjs")], { env: { ...process.env, SITE_PORT: String(SITE_PORT), PEER_PORT: String(PEER_PORT), QUIET: "1" }, stdio: "pipe" });
  t.after(() => child.kill());
  await new Promise((resolve, reject) => {
    let out = "";
    child.stdout.on("data", (d) => ((out += d), out.includes("Press Ctrl+C") && resolve()));
    child.on("exit", (c) => reject(new Error(`server exited ${c}`)));
    setTimeout(() => reject(new Error("server did not start")), 8000);
  });
  const base = `http://127.0.0.1:${SITE_PORT}`;
  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /script-src 'self'/);
  assert.match(page.headers.get("permissions-policy"), /microphone=\(self\)/);
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  assert.equal(page.headers.get("access-control-allow-origin"), null, "pages are not CORS-enabled");
  const manifest = await fetch(`${base}/agent-manifest.json`);
  assert.equal(manifest.headers.get("access-control-allow-origin"), "*");
  assert.equal((await manifest.json()).networks[0].front_man, "bakery_concierge");
  assert.equal((await fetch(`${base}/site-actions.js`)).headers.get("access-control-allow-origin"), null, "action modules stay same-origin");
  assert.notEqual((await fetch(`${base}/..%2f..%2fpackage.json`)).status, 200);
  assert.equal((await fetch(`${base}/`, { method: "POST" })).status, 405);
  const peer = await fetch(`http://127.0.0.1:${PEER_PORT}/riverbend_events.network.json`);
  assert.equal(peer.status, 200);
  assert.match(peer.headers.get("permissions-policy"), /microphone=\(\)/);
  assert.equal(peer.headers.get("access-control-allow-origin"), "*");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { BakeryService } from "../site/js/bakery-service.js";
import { StateStore } from "../site/js/state-store.js";
import { createHeadlessBakery, createFileFetch, PEER_ORIGIN } from "../tools/lib/headless.mjs";
import { ScriptedModel } from "../site/runtime/llm/scripted-model.js";
import { runSelfTest } from "../site/runtime/harness/self-test.js";

test("store: versions bump on commit; Memento rolls back a failed mutation", () => {
  const s = new StateStore({ cart: [], orders: [] });
  const seen = [];
  s.subscribe((_, info) => seen.push(info.version));
  s.transaction((d) => d.cart.push({ id: "x", quantity: 1 }));
  assert.equal(s.version, 2);
  assert.throws(() =>
    s.transaction((d) => {
      d.cart.push({ id: "y", quantity: 1 });
      throw new Error("boom");
    }),
  );
  assert.equal(s.getState().cart.length, 1, "partial change rolled back");
  assert.equal(s.version, 2);
  assert.deepEqual(seen, [2]);
});

test("bakery rules: sold out, quantities, delivery minimum, stale version", () => {
  const b = new BakeryService();
  assert.equal(b.addItem("cinnamon-roll", 1).ok, false);
  assert.equal(b.addItem("nope", 1).ok, false);
  assert.equal(b.addItem("flat-white", 0).ok, false);
  assert.ok(b.addItem("flat-white", 1).ok);
  assert.equal(b.previewOrder({ customer_name: "Sam Lee", fulfillment: "delivery", address: "1 Main St" }).ok, false, "delivery minimum $12");
  const v = b.version;
  assert.equal(b.previewOrder({ customer_name: "Sam Lee", fulfillment: "pickup" }).ok, true, "pickup has no subtotal minimum");
  assert.equal(b.placeDemoOrder({ customer_name: "Sam Lee", fulfillment: "pickup", expected_version: v - 1 }).ok, false, "stale version refused");
  const before = b.store.getState();
  assert.equal(b.placeDemoOrder({ customer_name: "1", fulfillment: "pickup", expected_version: v }).ok, false);
  assert.deepEqual(b.store.getState(), before, "refusal changes nothing");
  const ok = b.placeDemoOrder({ customer_name: "Sam Lee", fulfillment: "pickup", expected_version: v });
  assert.ok(ok.ok && ok.order.order_id.startsWith("DEMO-") && ok.order.demo === true);
  assert.equal(b.store.getState().cart.length, 0);
  assert.equal(b.setQuantities([{ item_id: "flat-white", quantity: 2 }, { item_id: "bogus", quantity: 1 }]).ok, false);
  assert.equal(b.store.getState().cart.length, 0, "all-or-nothing update");
});

test("grounding adapter returns only the requested scope with version + timestamp", () => {
  const b = new BakeryService();
  const menuOnly = b.agentState({ scope: "menu", dietary: ["vegan"] });
  assert.ok(menuOnly.menu.every((m) => m.dietary.includes("vegan")));
  assert.equal(menuOnly.cart, undefined);
  assert.equal(menuOnly.shop, undefined);
  assert.equal(typeof menuOnly.version, "number");
  assert.ok(menuOnly.as_of);
  const checkoutOnly = b.agentState({ scope: "checkout" });
  assert.deepEqual(checkoutOnly.checkout, {
    eligible: false,
    cart_empty: true,
    item_count: 0,
    current_subtotal: 0,
    minimum_subtotal: 12,
    amount_remaining: 12,
    delivery_fee_if_delivery: 3,
  });
  assert.equal(checkoutOnly.cart, undefined);
  assert.equal(checkoutOnly.latest_order, undefined);
});

test("AC-001: runtime loads manifest + network, validates, initializes the entry agent", async () => {
  const { runtime } = await createHeadlessBakery();
  const d = runtime.diagnostics();
  assert.equal(d.network.front, "bakery_concierge");
  assert.match(d.network.hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(d.actions.map((a) => a.name).sort(), ["add_to_cart", "get_bakery_info", "place_demo_order", "update_cart"]);
});

test("AC-002/003: grounded answers and honest 'not available'", async () => {
  const { runtime } = await createHeadlessBakery();
  const r1 = await runtime.send("How much is an almond croissant?");
  assert.ok(r1.ok && r1.text.includes("$4.50") && r1.verified);
  const r2 = await runtime.send("Do you sell wedding cakes?");
  assert.match(r2.text, /not on today's menu/);
});

test("straight menu reads return the grounded data without a second model round-trip", async () => {
  const model = new ScriptedModel([{ toolCalls: [{ name: "website_get_bakery_info", args: { scope: "menu", dietary: ["vegan"], category: "pastry" } }] }]);
  const { runtime } = await createHeadlessBakery({ provider: model });
  const result = await runtime.send("Which pastries are vegan?");
  assert.ok(result.ok && result.verified, result.error);
  assert.match(result.text, /Vegan Blueberry Muffin/);
  assert.match(result.text, /Vegan Apple Turnover/);
  assert.match(result.text, /Vegan Chocolate Banana Muffin/);
  assert.doesNotMatch(result.text, /Sourdough|Latte/);
  assert.equal(model.requests.length, 1);
  assert.ok(runtime.trace.snapshot().some((entry) => entry.type === "fast_answer"));
});

test("delivery-only request cannot add items and below-minimum bag never opens checkout form", async () => {
  const model = new ScriptedModel([
    { toolCalls: [{ name: "order_assistant", args: { request: "My Sam, give it for delivery" } }] },
    { toolCalls: [{ name: "website_add_to_cart", args: { item_id: "blueberry-muffin", quantity: 1 } }] },
    { toolCalls: [{ name: "render_form", args: { title: "Delivery details", fields: [{ id: "name" }, { id: "address" }, { id: "delivery_time" }] } }] },
  ]);
  const { runtime, service } = await createHeadlessBakery({ provider: model });
  service.addItem("blueberry-muffin", 1);
  const result = await runtime.send("My Sam, give it for delivery");
  assert.ok(result.ok, result.error);
  assert.match(result.text, /minimum subtotal of \$12\.00/);
  assert.match(result.text, /current bag subtotal is \$3\.50/);
  assert.match(result.text, /add at least \$8\.50 more/);
  assert.equal(service.store.getState().cart.length, 1, "blocked add did not alter the bag");
  assert.equal(service.store.getState().cart[0].quantity, 1);
  assert.equal(result.widgets.length, 0, "delivery form must wait until the minimum is met");
  assert.equal(model.requests.length, 3, "stop the order flow after the preflight refusal");
  assert.ok(runtime.trace.snapshot().some((entry) => entry.type === "cart_write_blocked"));
  assert.ok(runtime.trace.snapshot().some((entry) => entry.type === "checkout_blocked"));
});

test("order flow stops on a refused order preview and records the refusal", async () => {
  const model = new ScriptedModel([
    { toolCalls: [{ name: "order_assistant", args: { request: "Place my delivery order for Sam at 123 Main Street" } }] },
    { toolCalls: [{ name: "website_place_demo_order", args: { customer_name: "Sam Lee", fulfillment: "delivery", address: "123 Main Street", expected_version: 2 } }] },
    { content: "This should not be requested after refusal." },
  ]);
  let confirmations = 0;
  const { runtime, service } = await createHeadlessBakery({ provider: model, hooks: { confirm: async () => { confirmations++; return true; } } });
  service.addItem("blueberry-muffin", 1);
  const result = await runtime.send("Place my delivery order for Sam at 123 Main Street");
  assert.ok(result.ok, result.error);
  assert.match(result.text, /minimum subtotal of \$12\.00/);
  assert.equal(model.requests.length, 2, "the model is not called again after a refused preview");
  assert.equal(confirmations, 0, "a refused preview never opens confirmation");
  assert.equal(service.store.getState().orders.length, 0);
  assert.equal(result.receipts.at(-1)?.status, "refused");
});

test("order flow stops if action preview throws before confirmation", async () => {
  const model = new ScriptedModel([
    { toolCalls: [{ name: "order_assistant", args: { request: "Place my pickup order for Sam" } }] },
    { toolCalls: [{ name: "website_place_demo_order", args: { customer_name: "Sam Lee", fulfillment: "pickup", expected_version: 2 } }] },
    { content: "This should not be requested after preview failure." },
  ]);
  let confirmations = 0;
  const { runtime, service } = await createHeadlessBakery({ provider: model, hooks: { confirm: async () => { confirmations++; return true; } } });
  service.addItem("blueberry-muffin", 1);
  service.previewOrder = () => { throw new Error("preview service unavailable"); };
  const result = await runtime.send("Place my pickup order for Sam");
  assert.ok(result.ok, result.error);
  assert.match(result.text, /couldn't prepare that action for review/i);
  assert.equal(model.requests.length, 2, "stop rather than asking the model to retry");
  assert.equal(confirmations, 0);
  assert.equal(service.store.getState().orders.length, 0);
  assert.equal(result.receipts.at(-1)?.status, "error");
  assert.equal(runtime.trace.snapshot().some((entry) => entry.type === "action_preview_failed"), true);
});

test("AC-004: agent action updates the same state the page shows, with a receipt", async () => {
  const { runtime, service } = await createHeadlessBakery({ hooks: { confirm: async () => true } });
  const r = await runtime.send("Add two butter croissants and a flat white to my cart");
  assert.ok(r.ok);
  const cart = service.store.getState().cart;
  assert.deepEqual(cart, [{ id: "butter-croissant", quantity: 2 }, { id: "flat-white", quantity: 1 }]);
  assert.ok(r.receipts.some((x) => x.action === "add_to_cart" && x.status === "succeeded"));
});

test("AC-006 + AC-012: approve shows material details, executes once, discloses demo", async () => {
  let review;
  const { runtime, service } = await createHeadlessBakery({ hooks: { confirm: async (rv) => ((review = rv), true) } });
  service.addItem("lemon-tart", 2);
  const r = await runtime.send("Place my order for pickup, my name is Sam Lee");
  assert.ok(r.ok, r.error);
  assert.equal(review.details.total, 10.5);
  assert.equal(review.details.lines[0].quantity, 2);
  assert.equal(review.destination, "http://127.0.0.1:8080");
  assert.equal(service.store.getState().orders.length, 1);
  assert.match(r.text, /DEMO-/);
  assert.match(r.text, /no payment/i);
});

test("FR-CON-004: rejecting the dialog leaves state unchanged", async () => {
  const { runtime, service } = await createHeadlessBakery({ hooks: { confirm: async () => false } });
  service.addItem("flat-white", 1);
  const before = service.store.getState();
  const r = await runtime.send("Place my order for pickup, my name is Sam Lee");
  assert.ok(r.ok);
  assert.deepEqual(service.store.getState(), before);
  assert.doesNotMatch(r.text, /order (has been|was) placed/i);
});

test("FR-UI-004: missing details produce a form widget, not an order", async () => {
  const { runtime, service } = await createHeadlessBakery({ hooks: { confirm: async () => true } });
  service.addItem("flat-white", 1);
  const r = await runtime.send("Place my order please");
  assert.equal(r.widgets[0]?.type, "form");
  assert.equal(service.store.getState().orders.length, 0);
});

test("AC-007: page change while the dialog is open → stale, nothing placed", async () => {
  let svc;
  const { runtime, service } = await createHeadlessBakery({
    hooks: {
      confirm: async () => {
        svc.addItem("flat-white", 1); // visitor changes the cart on the page meanwhile
        return true;
      },
    },
  });
  svc = service;
  service.addItem("lemon-tart", 1);
  const r = await runtime.send("Place my order for pickup, my name is Sam Lee");
  assert.ok(r.ok);
  assert.equal(service.store.getState().orders.length, 0);
  assert.ok(runtime.trace.snapshot().some((e) => e.type === "stale_state" && e.phase === "after_approval"));
});

test("AC-008: the visitor-selected provider is the one used; key goes only to that router", async () => {
  const key = ["sk", "test", "Z".repeat(30)].join("-");
  const files = createFileFetch({
    passthrough: async (url, init) => {
      assert.ok(String(url).startsWith("https://api.openai.com/v1/"), `unexpected host ${url}`);
      assert.equal(init.headers.Authorization, `Bearer ${key}`);
      const body = JSON.parse(init.body);
      assert.equal(body.model, "gpt-4o-mini");
      assert.equal(body.temperature, 0);
      assert.equal(body.parallel_tool_calls, undefined === body.tools ? undefined : false);
      return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Hello! How can I help?" } }], usage: { prompt_tokens: 50, completion_tokens: 8 }, model: "gpt-4o-mini" }), { status: 200 });
    },
  });
  const { runtime } = await createHeadlessBakery({ fetch: files, provider: { provider: "openai", model: "gpt-4o-mini", apiKey: key } });
  const r = await runtime.send("hello");
  assert.ok(r.ok, r.error);
  const toOthers = files.log.filter((l) => !l.url.startsWith("https://api.openai.com"));
  assert.ok(toOthers.every((l) => !JSON.stringify(l.headers).includes(key)), "key never sent to site/peer");
  assert.ok(!JSON.stringify(runtime.diagnostics()).includes(key), "key never in diagnostics/trace");
});

test("AC-010/011: peer consent + execution boundary on the real peer bundle", async () => {
  let asked;
  const { runtime, fetchLog } = await createHeadlessBakery({ hooks: { consent: async (c) => ((asked = c), { approved: true }) } });
  const r = await runtime.send("Are there any events in Riverbend this weekend?");
  assert.ok(r.ok, r.error);
  assert.equal(asked.origin, PEER_ORIGIN);
  assert.match(r.text, /Winter Market/);
  assert.equal(r.provenance[0].network, "riverbend_events");
  assert.ok(fetchLog.filter((l) => l.origin === PEER_ORIGIN).every((l) => l.credentials === "omit"));
  assert.ok(runtime.trace.snapshot().some((e) => e.type === "peer_router_ignored"));
});

test("peer's own site action is unavailable to the caller (FR-PEER-007)", async () => {
  const model = new ScriptedModel([
    { toolCalls: [{ name: "riverbend_events", args: { request: "register me for the market" } }] },
    { toolCalls: [{ name: "website_register_for_event", args: { event: "Winter Market" } }] },
    { content: "Please register at the event." },
    { content: "Please register at the event itself." },
  ]);
  const { runtime } = await createHeadlessBakery({ provider: model, hooks: { consent: async () => ({ approved: true }) } });
  await runtime.send("register me for the market");
  const toolMsg = model.requests[2].messages.filter((m) => m.role === "tool").at(-1);
  assert.match(toolMsg.content, /not available to callers/);
});

test("admin kill-switch disables a tool without redesigning the site (FR-ADM-005)", async () => {
  const { runtime, service } = await createHeadlessBakery();
  runtime.setToolEnabled("website_add_to_cart", false);
  await runtime.send("Add two butter croissants to my cart");
  assert.equal(service.store.getState().cart.length, 0);
  runtime.setPeerEnabled(PEER_ORIGIN, false);
  const r = await runtime.send("What events are on this weekend?");
  assert.ok(r.ok);
  assert.ok(runtime.trace.snapshot().some((e) => e.type === "peer_policy" && e.allowed === false));
});

test("conformance self-test passes completely", async () => {
  const r = await runSelfTest();
  const failed = r.results.filter((x) => !x.passed);
  assert.equal(failed.length, 0, JSON.stringify(failed, null, 2));
});

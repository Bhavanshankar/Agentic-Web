import { test } from "node:test";
import assert from "node:assert/strict";
import { directHandoffAnswer, formatBakeryRead } from "../site/runtime/engine/fast-answers.js";
import { formatDeliveryEligibility, isFulfillmentOnlyRequest, normalizeCheckoutForm } from "../site/runtime/engine/checkout-helpers.js";

test("menu read formatter returns only grounded menu fields", () => {
  const answer = formatBakeryRead({ scope: "menu", dietary: ["vegan"], category: "pastry" }, {
    ok: true,
    menu: [{ name: "Vegan Blueberry Muffin", category: "pastry", price: 3.5, available: true, dietary: ["vegan", "dairy-free"], allergens: ["wheat"], description: "Wild blueberries and oat crumble." }],
  }, "Which pastries are vegan?");
  assert.match(answer, /Vegan Blueberry Muffin/);
  assert.match(answer, /\$3\.50/);
  assert.match(answer, /Wild blueberries and oat crumble/);
  assert.doesNotMatch(answer, /Allergens:/);
});

test("pastry question category overrides a broad or missing model category", () => {
  const answer = formatBakeryRead({ scope: "menu", dietary: ["vegan"] }, {
    ok: true,
    menu: [
      { name: "Vegan Blueberry Muffin", category: "pastry", price: 3.5, available: true, dietary: ["vegan"] },
      { name: "Country Sourdough Loaf", category: "bread", price: 7.5, available: true, dietary: ["vegan"] },
      { name: "Oat Milk Latte", category: "drink", price: 4.5, available: true, dietary: ["vegan"] },
    ],
  }, "Which pastries are vegan?");
  assert.match(answer, /Vegan Blueberry Muffin/);
  assert.doesNotMatch(answer, /Sourdough|Latte/);
});

test("checkout form exposes only supported fields and fulfillment-only intent is deterministic", () => {
  const { form, omitted } = normalizeCheckoutForm({ fields: [
    { id: "name", label: "Your name" },
    { id: "fulfillment" },
    { id: "address" },
    { id: "delivery_time", label: "Preferred delivery time" },
  ] });
  assert.deepEqual(form.fields.map((field) => field.id), ["customer_name", "fulfillment", "address"]);
  assert.deepEqual(omitted, ["delivery_time"]);
  assert.ok(form.fields.every((field) => field.id !== "delivery_time"));
  assert.equal(isFulfillmentOnlyRequest("My Sam, give it for delivery", "add_to_cart"), true);
  assert.equal(isFulfillmentOnlyRequest("Add one muffin and deliver it", "add_to_cart"), false);
  assert.match(formatDeliveryEligibility({ item_count: 1, current_subtotal: 3.5, minimum_subtotal: 12, amount_remaining: 8.5 }), /\$12\.00.*\$3\.50.*\$8\.50/);
});

test("allergen questions include the source list and severe-allergy reminder", () => {
  const answer = formatBakeryRead({ scope: "menu" }, {
    ok: true,
    menu: [{ name: "Almond Croissant", price: 4.5, available: true, dietary: ["vegetarian"], allergens: ["wheat", "milk", "egg", "tree nuts"], description: "Twice baked." }],
  }, "What allergens does the almond croissant contain?");
  assert.match(answer, /Allergens: wheat, milk, egg, tree nuts/);
  assert.match(answer, /confirm with bakery staff/);
});

test("shop and cart read formats use returned values only", () => {
  const shop = formatBakeryRead({ scope: "shop" }, { ok: true, shop: {
    name: "Lumen Lane Bakery", address: "12 Orchard Row, Riverbend", phone: "555-0100",
    hours: [{ days: "Sunday", open: null, close: null }],
    delivery: { fee: 3, free_over: 30, minimum: 12, radius_miles: 3 }, pickup_ready_minutes: 15,
    cannot_do: ["accept discount codes or coupons"],
  } }, "Can I use a coupon?");
  assert.match(shop, /Sunday: closed/);
  assert.match(shop, /\$30\.00/);
  assert.match(shop, /cannot accept discount codes or coupons/);
  const cart = formatBakeryRead({ scope: "cart" }, { ok: true, cart: {
    lines: [{ quantity: 2, name: "Butter Croissant", line_total: 7.5 }], subtotal: 7.5, delivery_fee_if_delivery: 3,
  } });
  assert.match(cart, /2 × Butter Croissant — \$7\.50/);
  assert.match(cart, /Delivery fee, if you choose delivery: \$3\.00/);
  assert.equal(formatBakeryRead({ scope: "all" }, { ok: true }), null);
});

test("direct handoff accepts only successful agent and partner answers", () => {
  const out = { status: "succeeded", result: { answer: "Grounded answer", verified: true } };
  assert.deepEqual(directHandoffAnswer({ kind: "agent" }, out), { text: "Grounded answer", verified: true });
  assert.deepEqual(directHandoffAnswer({ kind: "peer" }, out), { text: "Grounded answer", verified: true });
  assert.equal(directHandoffAnswer({ kind: "site_action" }, out), null);
  assert.equal(directHandoffAnswer({ kind: "agent" }, { status: "error", result: out.result }), null);
});

// Business logic for Lumen Lane Bakery. Pure JavaScript, no DOM, so the page,
// the agent actions, the tests and the eval harness all run the SAME rules
// (FR-ACT-007, NFR-MAI-002). Every write returns {ok:false, reason, field} on
// refusal and changes nothing.
import { MENU, SHOP, DIETARY_TAGS, CATEGORIES } from "./bakery-data.js";
import { StateStore } from "./state-store.js";

const dollars = (cents) => Math.round(cents) / 100;
const money = (cents) => `$${(cents / 100).toFixed(2)}`;
const NAME_RE = /^[\p{L}][\p{L} .'-]{1,59}$/u;
const MAX_QTY = 20;

export class BakeryService {
  constructor(store = new StateStore(), { clock = () => new Date() } = {}) {
    this.store = store;
    this.clock = clock;
    this.orderSeq = 0;
  }

  get version() {
    return this.store.version;
  }

  findItem(id) {
    return MENU.find((m) => m.id === id) ?? null;
  }

  totals(cart, fulfillment = "pickup") {
    const subtotalCents = cart.reduce((sum, line) => sum + (this.findItem(line.id)?.priceCents ?? 0) * line.quantity, 0);
    const d = SHOP.delivery;
    const deliveryFeeCents = fulfillment === "delivery" && subtotalCents < d.freeOverCents ? d.feeCents : 0;
    return { subtotalCents, deliveryFeeCents, totalCents: subtotalCents + deliveryFeeCents };
  }

  cartView(state = this.store.getState()) {
    const lines = state.cart.map((l) => {
      const item = this.findItem(l.id);
      return { item_id: l.id, name: item.name, quantity: l.quantity, unit_price: dollars(item.priceCents), line_total: dollars(item.priceCents * l.quantity) };
    });
    const t = this.totals(state.cart);
    return {
      lines,
      item_count: state.cart.reduce((n, l) => n + l.quantity, 0),
      subtotal: dollars(t.subtotalCents),
      delivery_fee_if_delivery: dollars(this.totals(state.cart, "delivery").deliveryFeeCents),
    };
  }

  deliveryEligibility(state = this.store.getState()) {
    const cart = this.cartView(state);
    const minimum = dollars(SHOP.delivery.minimumCents);
    return {
      eligible: cart.item_count > 0 && cart.subtotal >= minimum,
      cart_empty: cart.item_count === 0,
      item_count: cart.item_count,
      current_subtotal: cart.subtotal,
      minimum_subtotal: minimum,
      amount_remaining: Math.max(0, Math.round((minimum - cart.subtotal) * 100) / 100),
      delivery_fee_if_delivery: cart.delivery_fee_if_delivery,
    };
  }

  #cartResult(summary) {
    return { ok: true, summary, cart: this.cartView(), version: this.version };
  }

  /** Preview an add-to-cart write without changing site state. */
  previewAddItem(itemId, quantity) {
    const item = this.findItem(itemId);
    if (!item) return { ok: false, field: "item_id", reason: `There is no menu item "${itemId}".` };
    if (!item.available) return { ok: false, field: "item_id", reason: `${item.name} is sold out today.` };
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QTY) return { ok: false, field: "quantity", reason: `Quantity must be 1–${MAX_QTY}.` };
    const current = this.store.getState().cart.find((l) => l.id === itemId)?.quantity ?? 0;
    if (current + quantity > MAX_QTY) return { ok: false, field: "quantity", reason: `You can have at most ${MAX_QTY} of one item.` };
    const after = current + quantity;
    return {
      ok: true,
      title: "Review cart change",
      summary: `Add ${quantity} × ${item.name}`,
      notice: "This changes the cart on this website only. It does not place an order or take payment.",
      changes: [{
        name: item.name,
        before_quantity: current,
        change_quantity: quantity,
        after_quantity: after,
        unit_price: dollars(item.priceCents),
        line_total: dollars(item.priceCents * after),
      }],
      state_version: this.version,
    };
  }

  /** Preview exact set-quantity writes without changing site state. */
  previewSetQuantities(items) {
    if (!Array.isArray(items) || !items.length) return { ok: false, field: "items", reason: "Give at least one item." };
    for (const { item_id, quantity } of items) {
      const item = this.findItem(item_id);
      if (!item) return { ok: false, field: "item_id", reason: `There is no menu item "${item_id}".` };
      if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_QTY) return { ok: false, field: "quantity", reason: `Quantity must be 0–${MAX_QTY}.` };
      if (quantity > 0 && !item.available) return { ok: false, field: "item_id", reason: `${item.name} is sold out today.` };
    }

    // setQuantities applies entries in order, so show the final requested value
    // once per item even if a caller supplies the same id more than once.
    const finalQuantities = new Map(items.map(({ item_id, quantity }) => [item_id, quantity]));
    const currentCart = this.store.getState().cart;
    const changes = [...finalQuantities].map(([itemId, after]) => {
      const item = this.findItem(itemId);
      const before = currentCart.find((line) => line.id === itemId)?.quantity ?? 0;
      return {
        name: item.name,
        before_quantity: before,
        change_quantity: after - before,
        after_quantity: after,
        unit_price: dollars(item.priceCents),
        line_total: dollars(item.priceCents * after),
      };
    });
    return {
      ok: true,
      title: "Review cart change",
      summary: "Set the quantities shown below",
      notice: "This changes the cart on this website only. It does not place an order or take payment.",
      changes,
      state_version: this.version,
    };
  }

  addItem(itemId, quantity) {
    const item = this.findItem(itemId);
    if (!item) return { ok: false, field: "item_id", reason: `There is no menu item "${itemId}".` };
    if (!item.available) return { ok: false, field: "item_id", reason: `${item.name} is sold out today.` };
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QTY) return { ok: false, field: "quantity", reason: `Quantity must be 1–${MAX_QTY}.` };
    const current = this.store.getState().cart.find((l) => l.id === itemId)?.quantity ?? 0;
    if (current + quantity > MAX_QTY) return { ok: false, field: "quantity", reason: `You can have at most ${MAX_QTY} of one item.` };
    this.store.transaction((s) => {
      const line = s.cart.find((l) => l.id === itemId);
      if (line) line.quantity += quantity;
      else s.cart.push({ id: itemId, quantity });
    }, "add_item");
    return this.#cartResult(`Added ${quantity} × ${item.name}.`);
  }

  /** Set exact quantities (0 removes). Validates every line before changing any. */
  setQuantities(items) {
    if (!Array.isArray(items) || !items.length) return { ok: false, field: "items", reason: "Give at least one item." };
    for (const { item_id, quantity } of items) {
      const item = this.findItem(item_id);
      if (!item) return { ok: false, field: "item_id", reason: `There is no menu item "${item_id}".` };
      if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_QTY) return { ok: false, field: "quantity", reason: `Quantity must be 0–${MAX_QTY}.` };
      if (quantity > 0 && !item.available) return { ok: false, field: "item_id", reason: `${item.name} is sold out today.` };
    }
    this.store.transaction((s) => {
      for (const { item_id, quantity } of items) {
        const idx = s.cart.findIndex((l) => l.id === item_id);
        if (quantity === 0 && idx >= 0) s.cart.splice(idx, 1);
        else if (quantity > 0 && idx >= 0) s.cart[idx].quantity = quantity;
        else if (quantity > 0) s.cart.push({ id: item_id, quantity });
      }
    }, "set_quantities");
    return this.#cartResult("Cart updated.");
  }

  clearCart() {
    this.store.transaction((s) => {
      s.cart = [];
    }, "clear_cart");
  }

  #checkOrder({ customer_name, fulfillment, address }) {
    const state = this.store.getState();
    if (!state.cart.length) return { ok: false, field: "cart", reason: "The cart is empty." };
    const name = String(customer_name ?? "").trim();
    if (!NAME_RE.test(name)) return { ok: false, field: "customer_name", reason: "Please give a name of 2–60 letters." };
    if (!["pickup", "delivery"].includes(fulfillment)) return { ok: false, field: "fulfillment", reason: "Choose pickup or delivery." };
    const t = this.totals(state.cart, fulfillment);
    if (fulfillment === "delivery") {
      if (String(address ?? "").trim().length < 5) return { ok: false, field: "address", reason: "Delivery needs a street address." };
      if (t.subtotalCents < SHOP.delivery.minimumCents) {
        const eligibility = this.deliveryEligibility(state);
        return {
          ok: false,
          code: "DELIVERY_MINIMUM",
          field: "cart",
          reason: `Delivery needs a subtotal of at least ${money(SHOP.delivery.minimumCents)}. The current subtotal is ${money(t.subtotalCents)}; add ${money(Math.max(0, SHOP.delivery.minimumCents - t.subtotalCents))} more.`,
          checkout: eligibility,
        };
      }
    }
    return { ok: true, state, name, totals: t };
  }

  /** Review details for the confirmation dialog. Changes nothing (FR-CON-002). */
  previewOrder(args) {
    const c = this.#checkOrder(args);
    if (!c.ok) return c;
    return {
      ok: true,
      title: "Place DEMO order",
      demo_notice: "Demonstration only — no payment is taken and nothing will be baked or delivered.",
      lines: this.cartView(c.state).lines,
      subtotal: dollars(c.totals.subtotalCents),
      delivery_fee: dollars(c.totals.deliveryFeeCents),
      total: dollars(c.totals.totalCents),
      customer_name: c.name,
      fulfillment: args.fulfillment,
      address: args.fulfillment === "delivery" ? String(args.address).trim() : null,
      ready: args.fulfillment === "pickup" ? `about ${SHOP.pickupReadyMinutes} minutes after ordering` : "as soon as possible",
      state_version: this.version,
    };
  }

  /** Consequential (in a real shop). Refuses a stale expected_version (FR-CON-005). */
  placeDemoOrder(args) {
    if (args.expected_version !== undefined && args.expected_version !== this.version) {
      return { ok: false, field: "expected_version", reason: `The cart changed (version ${args.expected_version} → ${this.version}). Read it again and re-confirm.` };
    }
    const c = this.#checkOrder(args);
    if (!c.ok) return c;
    const orderId = `DEMO-${(Date.now() % 1e6).toString(36).toUpperCase().padStart(4, "0")}${(++this.orderSeq).toString(36).toUpperCase()}`;
    const order = {
      order_id: orderId,
      demo: true,
      placed_at: this.clock().toISOString(),
      customer_name: c.name,
      fulfillment: args.fulfillment,
      address: args.fulfillment === "delivery" ? String(args.address).trim() : null,
      lines: this.cartView(c.state).lines,
      subtotal: dollars(c.totals.subtotalCents),
      delivery_fee: dollars(c.totals.deliveryFeeCents),
      total: dollars(c.totals.totalCents),
    };
    this.store.transaction((s) => {
      s.orders.push(order);
      s.cart = [];
    }, "place_order");
    return { ok: true, summary: `Demo order ${orderId} recorded.`, order, demo_notice: "DEMO ONLY: no payment taken, nothing will be baked or delivered.", version: this.version };
  }

  menuView({ dietary = [], category = null } = {}) {
    return MENU.filter((m) => dietary.every((d) => m.dietary.includes(d)) && (!category || m.category === category)).map((m) => ({
      id: m.id,
      name: m.name,
      category: m.category,
      price: dollars(m.priceCents),
      dietary: [...m.dietary],
      allergens: [...m.allergens],
      available: m.available,
      description: m.description,
    }));
  }

  shopView() {
    const d = SHOP.delivery;
    return {
      name: SHOP.name,
      address: SHOP.address,
      phone: SHOP.phone,
      hours: SHOP.hours.map((h) => ({ ...h })),
      delivery: { fee: dollars(d.feeCents), free_over: dollars(d.freeOverCents), minimum: dollars(d.minimumCents), radius_miles: d.radiusMiles },
      pickup_ready_minutes: SHOP.pickupReadyMinutes,
      cannot_do: [...SHOP.cannotDo],
    };
  }

  /**
   * Grounding adapter output: only the requested subset of state (FR-GRD-004),
   * stamped with version and timestamp (FR-GRD-006).
   */
  agentState({ scope = "all", dietary = [], category = null } = {}) {
    const state = this.store.getState();
    const out = { ok: true, version: this.version, as_of: this.clock().toISOString(), demo_site: true };
    if (scope === "all" || scope === "menu") out.menu = this.menuView({ dietary, category });
    if (scope === "all" || scope === "cart") out.cart = this.cartView(state);
    if (scope === "all" || scope === "shop") out.shop = this.shopView();
    if (scope === "all" || scope === "cart") out.latest_order = state.orders.at(-1) ?? null;
    if (scope === "checkout") out.checkout = this.deliveryEligibility(state);
    return out;
  }
}

export { DIETARY_TAGS, CATEGORIES, money };

// Same-origin client for the hackathon host's server-owned bakery state.
// The browser keeps a render mirror; cart/order writes are accepted only by the
// Node API, which records a metadata-only audit entry before returning success.
import { BakeryService } from "./bakery-service.js";
import { StateStore } from "./state-store.js";

export class RemoteBakeryClient {
  constructor({ fetchFn = globalThis.fetch?.bind(globalThis) } = {}) {
    this.fetchFn = fetchFn;
    this.store = new StateStore();
    this.local = new BakeryService(this.store);
    this.serverVersion = 1;
    this.readyError = null;
    this.ready = this.refresh().catch((error) => {
      this.readyError = error;
      return null;
    });
  }

  get version() {
    return this.serverVersion;
  }

  findItem(...args) { return this.local.findItem(...args); }
  cartView(...args) { return this.local.cartView(...args); }
  totals(...args) { return this.local.totals(...args); }

  async #request(url, { method = "GET", body } = {}) {
    const response = await this.fetchFn(url, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin",
      cache: "no-store",
    });
    let data;
    try { data = await response.json(); }
    catch { throw new Error("The bakery server returned an unreadable response."); }
    if (!response.ok && ![409, 422].includes(response.status)) {
      const error = new Error(data.error ?? `Bakery server returned HTTP ${response.status}.`);
      error.code = data.code ?? "SERVER_ERROR";
      throw error;
    }
    return { response, data };
  }

  async #ensureReady() {
    await this.ready;
    if (this.readyError) throw this.readyError;
  }

  #sync(state, version) {
    if (Number.isSafeInteger(version)) this.serverVersion = version;
    if (!state || !state.cart) return;
    const next = {
      cart: state.cart.lines.map((line) => ({ id: line.item_id, quantity: line.quantity })),
      orders: state.latest_order ? [state.latest_order] : [],
    };
    const current = this.store.getState();
    if (JSON.stringify(current) === JSON.stringify(next)) return;
    this.store.transaction((draft) => {
      draft.cart = next.cart;
      draft.orders = next.orders;
    }, "server_sync");
  }

  #apiUrl(route, params = new URLSearchParams()) {
    const query = new URLSearchParams(params);
    query.set("route", route);
    return `/api/index?${query}`;
  }

  async refresh(scope = "all") {
    const { data } = await this.#request(this.#apiUrl("bakery/state", new URLSearchParams({ scope })));
    if (!data.ok) throw new Error(data.error ?? "Could not read bakery state.");
    this.#sync(data.state, data.version);
    return data.state;
  }

  async agentState({ scope = "all", dietary = [], category = null } = {}) {
    await this.#ensureReady();
    const params = new URLSearchParams({ scope });
    for (const tag of dietary) params.append("dietary", tag);
    if (category) params.set("category", category);
    const { data } = await this.#request(this.#apiUrl("bakery/state", params));
    if (!data.ok) throw new Error(data.error ?? "Could not read bakery state.");
    this.#sync(data.state, data.version);
    return { ...data.state, version: data.version };
  }

  async previewAction(action, args) {
    await this.#ensureReady();
    const { response, data } = await this.#request(this.#apiUrl("bakery/preview"), { method: "POST", body: { action, args } });
    if (!response.ok || !data.ok) {
      const error = new Error(data.error ?? "Could not prepare the action review.");
      error.code = data.code ?? "PREVIEW_FAILED";
      throw error;
    }
    this.serverVersion = data.preview.state_version;
    return { preview: data.preview, proposalId: data.proposal_id };
  }

  async commitProposal(proposalId) {
    const { response, data } = await this.#request(this.#apiUrl("bakery/commit"), { method: "POST", body: { proposal_id: proposalId } });
    this.#sync(data.state, data.state?.version);
    if (!response.ok || !data.ok) {
      if (data.code === "STALE_STATE") await this.refresh().catch(() => {});
      return { ok: false, reason: data.error ?? "The action was refused." };
    }
    return data.result;
  }

  async #siteAction(action, args) {
    await this.#ensureReady();
    const { response, data } = await this.#request(this.#apiUrl("bakery/action"), {
      method: "POST",
      body: { action, args, expected_version: this.serverVersion },
    });
    this.#sync(data.state, data.state?.version);
    if (!response.ok || !data.ok) {
      if (data.code === "STALE_STATE") await this.refresh().catch(() => {});
      return { ok: false, reason: data.error ?? "The action was refused." };
    }
    return data.result;
  }

  async addItem(itemId, quantity) {
    return this.#siteAction("add_to_cart", { item_id: itemId, quantity });
  }
  async setQuantities(items) {
    return this.#siteAction("update_cart", { items });
  }
  async placeDemoOrder(args) {
    return this.#siteAction("place_demo_order", { ...args, expected_version: args.expected_version ?? this.serverVersion });
  }

  async previewAddItem(itemId, quantity) {
    return (await this.previewAction("add_to_cart", { item_id: itemId, quantity })).preview;
  }
  async previewSetQuantities(items) {
    return (await this.previewAction("update_cart", { items })).preview;
  }
  async previewOrder(args) {
    return (await this.previewAction("place_demo_order", args)).preview;
  }
}

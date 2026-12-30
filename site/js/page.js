// The ordinary website UI. It knows nothing about agents: it renders BakeryService
// state and re-renders whenever the store changes — whether a human click or an
// agent action caused the change (FR-ACT-006, doc §12.1 "update notifications").
import { bakery, store } from "./app-instance.js";
import { MENU, SHOP } from "./bakery-data.js";

const $ = (sel) => document.querySelector(sel);
const money = (cents) => `$${(cents / 100).toFixed(2)}`;
const menuPhotos = {
  "butter-croissant": "assets/butter-croissant.webp",
  "almond-croissant": "assets/almond-croissant.webp",
  "cinnamon-roll": "assets/cinnamon-roll.webp",
  "blueberry-muffin": "assets/blueberry-muffin.webp",
  "chocolate-brownie": "assets/chocolate-brownie.webp",
  "sourdough-loaf": "assets/sourdough.webp",
  "flat-white": "assets/flat-white.webp",
  "lemon-tart" :"assets/lemon-tart.png",
  "seeded-rye": "assets/seeded-rye.png",
  "feta-quiche":"assets/feta-quiche.png",
  "oat-latte":"assets/oat-latte.png",
  "hibiscus-tea":"assets/hibiscus-tea.png",
  "apple-turnover": "assets/apple-turnover.png",
  "chocolate-banana-muffin": "assets/chocolate-banana-muffin.png"
};
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  e.append(...kids);
  return e;
};

let filter = "all";

function renderMenu() {
  const grid = $("#menu-grid");
  const visibleMenu = MENU.filter((m) => filter === "all" || m.dietary.includes(filter));
  $("#menu-count").textContent = `${visibleMenu.length} fresh favorites`;
  grid.replaceChildren(
    ...visibleMenu.map((m) =>
      el(
        "li",
        { class: `menu-card menu-card-${m.category}${m.available ? "" : " sold-out"}` },
        el("div", { class: `menu-visual menu-visual-${m.category}` },
          menuPhotos[m.id]
            ? el("img", { class: "menu-photo", src: menuPhotos[m.id], alt: `Photo of ${m.name} from Lumen Lane Bakery`, loading: "lazy" })
            : el("div", { class: "menu-photo-pending", role: "img", "aria-label": `${m.name} product photo pending` }),
          !m.available ? el("span", { class: "menu-status" }, "Back tomorrow") : ""),
        el("div", { class: "menu-top" }, el("h3", {}, m.name), el("span", { class: "price" }, money(m.priceCents))),
        el("p", { class: "desc" }, m.description),
        el("p", { class: "tags" }, ...m.dietary.map((d) => el("span", { class: "tag" }, d))),
        el("p", { class: "allergens small" }, `Allergens: ${m.allergens.length ? m.allergens.join(", ") : "none listed"}`),
        m.available
          ? el("button", { type: "button", class: "btn", "aria-label": `Add ${m.name} to cart`, onclick: (event) => runSiteAction(bakery.addItem(m.id, 1), event.currentTarget) }, "Add to cart")
          : el("p", { class: "soldout-label" }, "Sold out today"),
      ),
    ),
  );
}

function renderCart() {
  const state = store.getState();
  const view = bakery.cartView(state);
  $("#cart-count").textContent = String(view.item_count);
  $("#cart-count").setAttribute("aria-label", `${view.item_count} ${view.item_count === 1 ? "item" : "items"} in cart`);
  const body = $("#cart-body");
  if (!view.lines.length) {
    body.replaceChildren(el("p", { class: "empty" }, "Your cart is empty."));
  } else {
    body.replaceChildren(
      el(
        "table",
        { class: "cart-table" },
        el("caption", { class: "sr-only" }, "Cart contents"),
        el("thead", {}, el("tr", {}, el("th", { scope: "col" }, "Item"), el("th", { scope: "col" }, "Qty"), el("th", { scope: "col", class: "num" }, "Total"), el("th", { scope: "col" }, el("span", { class: "sr-only" }, "Actions")))),
        el(
          "tbody",
          {},
          ...view.lines.map((l) =>
            el(
              "tr",
              {},
              el("td", {}, l.name),
              el(
                "td",
                {},
                el("button", { type: "button", class: "qty", "aria-label": `One fewer ${l.name}`, onclick: (event) => runSiteAction(bakery.setQuantities([{ item_id: l.item_id, quantity: l.quantity - 1 }]), event.currentTarget) }, "−"),
                el("span", { class: "qty-n" }, String(l.quantity)),
                el("button", { type: "button", class: "qty", "aria-label": `One more ${l.name}`, onclick: (event) => runSiteAction(bakery.addItem(l.item_id, 1), event.currentTarget) }, "+"),
              ),
              el("td", { class: "num" }, `$${l.line_total.toFixed(2)}`),
              el("td", {}, el("button", { type: "button", class: "link", onclick: (event) => runSiteAction(bakery.setQuantities([{ item_id: l.item_id, quantity: 0 }]), event.currentTarget) }, "Remove")),
            ),
          ),
        ),
        el("tfoot", {}, el("tr", {}, el("th", { scope: "row", colspan: "2" }, "Subtotal"), el("td", { class: "num" }, `$${view.subtotal.toFixed(2)}`), el("td", {}))),
      ),
      el("p", { class: "small" }, `Cart version ${bakery.version} — the assistant checks this before placing an order.`),
    );
  }
  const last = state.orders.at(-1);
  $("#order-receipt").replaceChildren(
    last
      ? el(
          "div",
          { class: "receipt" },
          el("strong", {}, `DEMO order ${last.order_id} — ${last.fulfillment}`),
          el("p", {}, `${last.lines.map((l) => `${l.quantity} × ${l.name}`).join(", ")} · total $${last.total.toFixed(2)}`),
          el("p", { class: "small" }, "Demonstration only: no payment was taken and nothing will be baked or delivered."),
        )
      : "",
  );
}

function notify(result) {
  if (result && result.ok === false) $("#checkout-error").textContent = result.reason;
  else $("#checkout-error").textContent = "";
}

async function runSiteAction(action, button) {
  button.disabled = true;
  try { notify(await action); }
  catch (error) { notify({ ok: false, reason: error.message ?? "The bakery server is unavailable." }); }
  finally { button.disabled = false; }
}

function renderVisit() {
  $("#hours").replaceChildren(...SHOP.hours.map((h) => el("li", {}, `${h.days}: ${h.open ? `${h.open}–${h.close}` : "closed"}`)));
  $("#address").textContent = SHOP.address;
  $("#phone").textContent = `Phone ${SHOP.phone}`;
  $("#cannot").replaceChildren(...SHOP.cannotDo.map((c) => el("li", {}, c)));
}

function wireBakeryLoop() {
  const video = $(".bakery-loop");
  const hero = $("#hero");
  if (!video || !hero) return;
  const header = $(".site-header");
  const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
  const syncPlayback = () => {
    const headerBottom = header?.getBoundingClientRect().bottom ?? 0;
    const afterHero = hero.getBoundingClientRect().bottom <= headerBottom + 12;
    document.body.classList.toggle("background-video-active", afterHero);
    if (!afterHero || motionPreference.matches) {
      if (!video.paused) video.pause();
      return;
    }
    if (video.paused) video.play().catch(() => {});
  };
  let frameQueued = false;
  const scheduleSync = () => {
    if (frameQueued) return;
    frameQueued = true;
    requestAnimationFrame(() => {
      frameQueued = false;
      syncPlayback();
    });
  };
  syncPlayback();
  window.addEventListener("scroll", scheduleSync, { passive: true });
  window.addEventListener("resize", scheduleSync, { passive: true });
  motionPreference.addEventListener("change", syncPlayback);
}

function wireUp() {
  document.querySelectorAll(".filter").forEach((b) =>
    b.addEventListener("click", () => {
      filter = b.dataset.filter;
      document.querySelectorAll(".filter").forEach((x) => {
        x.classList.toggle("is-active", x === b);
        x.setAttribute("aria-pressed", String(x === b));
      });
      renderMenu();
    }),
  );
  const form = $("#checkout");
  form.addEventListener("change", () => {
    $("#co-address-field").hidden = form.fulfillment.value !== "delivery";
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      const res = await bakery.placeDemoOrder({
        customer_name: form.customer_name.value,
        fulfillment: form.fulfillment.value,
        address: form.address.value,
        expected_version: bakery.version,
      });
      notify(res);
    } catch (error) {
      notify({ ok: false, reason: error.message ?? "The bakery server is unavailable." });
    } finally {
      submit.disabled = false;
    }
  });
  store.subscribe(renderCart);
}

renderMenu();
renderCart();
renderVisit();
wireBakeryLoop();
wireUp();
bakery.ready.then(renderCart);

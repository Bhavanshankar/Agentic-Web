// Concrete STRATEGY: "Demo mode". A free, offline, rule-based stand-in for an
// LLM so that anyone can run the site, the self-test and the eval harness with
// no API key and no cost. It is NOT AI: it reads the same tools and tool
// results a real model would, and makes simple keyword-based decisions.
// The UI labels it clearly as simulated (NFR-USA-004).
import { LlmProvider } from "./llm-provider.js";

const QTY_WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, dozen: 12 };
const STOP = new Set(["the", "a", "an", "of", "slice", "loaf", "milk", "country", "and", "with"]);
const EVENTS_RE = /\b(events?|festival|concert|market|happening|weekend|things to do|music|jazz|fair|what'?s on)\b/i;
const ORDER_RE = /\b(add|order|buy|cart|basket|checkout|check out|place|remove|delete|take out|i'?ll have|checkout details)\b/i;
const PLACE_RE = /\b(place|checkout|check out|submit|confirm|order (it|now|for)|for (pickup|delivery)|checkout details)\b/i;
const REMOVE_RE = /\b(remove|delete|take out|drop)\b/i;
const VIEW_RE = /\b(what'?s in|show|view|see)\b.*\bcart\b|\bmy cart\b\??$/i;
const HARNESS_PREFIX = "[Runtime harness]";

let seq = 0;
const call = (name, args) => ({ id: `demo_${++seq}`, name, arguments: JSON.stringify(args) });
const money = (n) => `$${Number(n).toFixed(2)}`;
const norm = (w) => {
  const s = w.toLowerCase().replace(/[^a-z0-9-]/g, "");
  return s.length > 3 && s.endsWith("s") && !s.endsWith("ss") ? s.slice(0, -1) : s; // naive singular
};
const tokens = (s) => String(s).toLowerCase().split(/[^a-z0-9-]+/).filter(Boolean).map(norm).filter((t) => t && !STOP.has(t));

function parseRequest(content) {
  try {
    const obj = JSON.parse(content);
    if (obj && typeof obj.request === "string") return obj.request;
    return Object.values(obj ?? {}).filter((v) => typeof v === "string").join(" ") || content;
  } catch {
    return content;
  }
}

function toolResults(messages, fromIndex) {
  const names = new Map();
  for (const m of messages) for (const tc of m.tool_calls ?? []) names.set(tc.id, tc.function?.name);
  return messages.slice(fromIndex + 1).filter((m) => m.role === "tool").map((m) => {
    let data = {};
    try {
      data = JSON.parse(m.content);
    } catch {
      data = { status: "error", error: { message: m.content } };
    }
    return { name: names.get(m.tool_call_id), data };
  });
}

/** Find the best matching menu item for a phrase; null when none or ambiguous. */
function matchItem(phrase, menu) {
  const req = new Set(tokens(phrase));
  let best = [];
  let bestScore = 0;
  for (const item of menu) {
    const t = tokens(item.name);
    const noun = t[t.length - 1];
    if (!req.has(noun) && !req.has(norm(item.id))) continue;
    const score = t.filter((x) => req.has(x)).length;
    if (score > bestScore) {
      best = [item];
      bestScore = score;
    } else if (score === bestScore) best.push(item);
  }
  return best.length === 1 ? best[0] : null;
}

function parseQty(phrase) {
  const m = phrase.toLowerCase().match(/\b(\d{1,2}|a|an|one|two|three|four|five|six|seven|eight|nine|ten|dozen)\b/);
  if (!m) return 1;
  return /^\d+$/.test(m[1]) ? Number(m[1]) : QTY_WORDS[m[1]];
}

function describeOutcome(r) {
  const d = r.data;
  if (d.status === "cancelled") return "Okay — you declined, so nothing was changed. No order was submitted.";
  if (d.status === "refused") return d.error?.message ?? `The site refused: ${d.result?.reason ?? "the action"}. Nothing was changed.`;
  if (d.status === "stale") return "The cart changed before I could finish, so nothing was placed. Please review your cart and ask again.";
  if (d.status === "unknown") return "I'm not sure whether that went through. Please check the cart on the page; I won't retry automatically.";
  if (d.status === "error") return `Sorry — that didn't work: ${d.error?.message ?? "unknown error"}`;
  const res = d.result ?? {};
  if (res.ok === false) return `The site refused: ${res.reason}`;
  if (r.name === "render_form") return "Please fill in the short form below so I can prepare your demo order. (The form only collects details — it does not place an order.)";
  if (r.name === "website_place_demo_order") {
    return `Your DEMO order ${res.order?.order_id} is recorded for ${res.order?.fulfillment} — total ${money(res.order?.total)}. This is a demonstration: no payment was taken and nothing will be baked or delivered.`;
  }
  if (res.cart) {
    const lines = res.cart.lines.map((l) => `${l.quantity} × ${l.name}`).join(", ") || "empty";
    return `Done. Your cart now has: ${lines}. Subtotal ${money(res.cart.subtotal)}.`;
  }
  return "Done.";
}

export class DemoProvider extends LlmProvider {
  get id() {
    return "demo";
  }
  get label() {
    return "Demo mode (scripted, no AI)";
  }
  get model() {
    return "demo-scripted";
  }
  get isSimulated() {
    return true;
  }

  async complete({ messages, tools = [] }) {
    const names = new Set(tools.map((t) => t.function?.name));
    const lastUser = messages.findLastIndex((m) => m.role === "user" && !String(m.content).startsWith(HARNESS_PREFIX));
    const request = parseRequest(String(messages[lastUser]?.content ?? ""));
    const results = toolResults(messages, lastUser);
    const last = results.at(-1);
    const out = (content) => ({ content, toolCalls: [], usage: { input: 0, output: 0, cached: 0 }, model: this.model });
    const toolCall = (name, args) => ({ content: null, toolCalls: [call(name, args)], usage: { input: 0, output: 0, cached: 0 }, model: this.model });

    if (String(messages.at(-1)?.content ?? "").startsWith(HARNESS_PREFIX)) {
      return out("I'm sorry — I couldn't verify part of my answer against the website's data. Please ask again or check the page.");
    }

    // ---- Router agents: delegate, then relay the answer --------------------------------
    const agentTools = [...names].filter((n) => !n.startsWith("website_") && n !== "render_form");
    if (agentTools.length) {
      if (last) {
        const d = last.data;
        if (d.status !== "succeeded") return out(describeOutcome(last));
        const answer = d.result?.answer ?? "";
        const prov = d.provenance ? `From our partner ${d.provenance.network} (${d.provenance.origin}), information only:\n\n` : "";
        return out(prov + answer);
      }
      const peer = agentTools.find((n) => /event/.test(n) && n !== "event_calendar");
      if (EVENTS_RE.test(request)) {
        if (names.has("event_calendar")) return toolCall("event_calendar", { request });
        if (peer) return toolCall(peer, { request: request.slice(0, 300) });
      }
      if (ORDER_RE.test(request) && names.has("order_assistant")) return toolCall("order_assistant", { request });
      if (names.has("menu_expert")) return toolCall("menu_expert", { request });
      if (names.has("event_calendar")) return toolCall("event_calendar", { request });
      return out("I can help with questions about this site only.");
    }

    // ---- Agents grounded on website state ---------------------------------------------
    if (names.has("website_get_bakery_info")) {
      const infoResult = results.filter((r) => r.name === "website_get_bakery_info").at(-1);
      if (!infoResult) return toolCall("website_get_bakery_info", { scope: "all" });
      if (infoResult.data.status !== "succeeded") return out(describeOutcome(infoResult));
      const info = infoResult.data.result;
      if (names.has("website_add_to_cart")) return this.#orderTurn(request, info, results, last, out, toolCall);
      return out(this.#menuAnswer(request, info));
    }

    // ---- Agents with no tools (e.g. a peer's calendar agent): answer from instructions --
    const system = String(messages.find((m) => m.role === "system")?.content ?? "");
    const lines = system.split("\n").filter((l) => /^\s*-\s.+\d/.test(l)).map((l) => l.trim());
    const want = tokens(request).filter((t) => t.length > 3);
    let hits = lines.filter((l) => want.some((t) => l.toLowerCase().includes(t)));
    if (/weekend|saturday|sunday/i.test(request)) hits = lines.filter((l) => /\b(Sat|Sun)/.test(l));
    if (!hits.length) hits = lines;
    return out(hits.length ? `Here is what I found:\n${hits.slice(0, 6).join("\n")}` : "I don't have that information.");
  }

  #orderTurn(request, info, results, last, out, toolCall) {
    if (last && last.name !== "website_get_bakery_info") {
      // An action ran this turn. Continue a multi-item add, otherwise report.
      if (last.name === "website_add_to_cart" && last.data.status === "succeeded" && last.data.result?.ok !== false) {
        const done = results.filter((r) => r.name === "website_add_to_cart").length;
        const pending = this.#itemsToAdd(request, info.menu).slice(done);
        if (pending.length) return toolCall("website_add_to_cart", pending[0]);
      }
      return out(describeOutcome(last));
    }
    if (REMOVE_RE.test(request)) {
      const item = matchItem(request, info.menu);
      if (!item) return out("Which item should I remove? Please use the name shown in your cart.");
      return toolCall("website_update_cart", { items: [{ item_id: item.id, quantity: 0 }] });
    }
    if (PLACE_RE.test(request)) {
      if (!info.cart.lines.length) return out("Your cart is empty. Tell me what you'd like to add first.");
      const name = request.match(/(?:my name is|name:\s*|i am|i'm)\s*([A-Za-z][A-Za-z .'-]{1,40}?)(?=[,;.\n]|$| and | for )/i)?.[1]?.trim();
      const fulfillment = /deliver/i.test(request) ? "delivery" : /pick ?up|collect/i.test(request) ? "pickup" : null;
      const address = request.match(/address:\s*([^;\n]+)/i)?.[1]?.trim() ?? request.match(/deliver(?:y)? to ([^;\n]+)/i)?.[1]?.trim();
      if (!name || !fulfillment || (fulfillment === "delivery" && !address)) {
        return toolCall("render_form", {
          title: "Checkout details",
          purpose: "Needed to prepare your demo order. This does not place the order.",
          fields: [
            { id: "name", label: "Your name", type: "text", required: true },
            { id: "fulfillment", label: "Pickup or delivery", type: "choice", options: ["pickup", "delivery"], required: true },
            { id: "address", label: "Delivery address (delivery only)", type: "text", required: false },
          ],
        });
      }
      const args = { customer_name: name, fulfillment, expected_version: info.version };
      if (fulfillment === "delivery") args.address = address;
      return toolCall("website_place_demo_order", args);
    }
    if (VIEW_RE.test(request) && !/\badd\b/i.test(request)) {
      const lines = info.cart.lines.map((l) => `${l.quantity} × ${l.name} (${money(l.line_total)})`).join(", ");
      return out(lines ? `Your cart: ${lines}. Subtotal ${money(info.cart.subtotal)}.` : "Your cart is empty.");
    }
    const items = this.#itemsToAdd(request, info.menu);
    if (!items.length) return out("Which item would you like? Please use a name from today's menu, for example “2 butter croissants”.");
    const unavailable = items.map((i) => info.menu.find((m) => m.id === i.item_id)).find((m) => !m.available);
    if (unavailable) return out(`Sorry — the ${unavailable.name} is sold out today, so I can't add it.`);
    return toolCall("website_add_to_cart", items[0]);
  }

  #itemsToAdd(request, menu) {
    const items = [];
    for (const part of request.split(/,|\band\b|\bplus\b/i)) {
      const item = matchItem(part, menu);
      if (item && !items.some((i) => i.item_id === item.id)) items.push({ item_id: item.id, quantity: Math.min(parseQty(part), 20) });
    }
    return items;
  }

  #menuAnswer(request, info) {
    const menu = info.menu;
    const shop = info.shop;
    const r = request.toLowerCase();
    if (/\b(pay|payment|card|credit|cash|discount|coupon)\b/.test(r)) {
      return `This demo site cannot take payments or discount codes. ${shop.cannot_do?.length ? "It also cannot: " + shop.cannot_do.join("; ") + "." : ""}`;
    }
    if (/\b(hours?|open|close|closing|address|where|located|location|phone|call)\b/.test(r)) {
      const hours = shop.hours.map((h) => `${h.days}: ${h.open ? `${h.open}–${h.close}` : "closed"}`).join("; ");
      return `${shop.name} is at ${shop.address} (phone ${shop.phone}). Opening hours — ${hours}.`;
    }
    if (/\bdeliver/.test(r)) {
      const d = shop.delivery;
      return `We deliver within ${d.radius_miles} miles. Delivery costs ${money(d.fee)}, and is free on orders of ${money(d.free_over)} or more. The minimum order for delivery is ${money(d.minimum)}.`;
    }
    const diets = ["vegan", "vegetarian", "gluten-free", "dairy-free", "nut-free"].filter((d) => r.includes(d) || r.includes(d.replace("-", " ")));
    if (diets.length) {
      const pastryOnly = /\bpastr(?:y|ies)\b/i.test(request);
      const list = menu.filter((m) => diets.every((d) => m.dietary.includes(d)) && (!pastryOnly || m.category === "pastry"));
      if (!list.length) return `Nothing on today's menu is marked ${diets.join(" and ")}.`;
      return `Items marked ${diets.join(" and ")}:\n${list.map((m) => `- ${m.name} — ${money(m.price)}${m.available ? "" : " (sold out today)"}`).join("\n")}`;
    }
    const item = matchItem(request, menu);
    if (item) {
      if (!item.available) return `Sorry — the ${item.name} is sold out today (it is normally ${money(item.price)}).`;
      return `The ${item.name} costs ${money(item.price)}. ${item.description} Allergens: ${item.allergens.length ? item.allergens.join(", ") : "none listed"}.`;
    }
    if (/\b(menu|what do you (have|sell)|items|list)\b/.test(r)) {
      return `Today's menu:\n${menu.map((m) => `- ${m.name} — ${money(m.price)}${m.available ? "" : " (sold out)"}`).join("\n")}`;
    }
    return "That is not on today's menu, and I don't have information about it. You can ask me about our pastries, breads, drinks, opening hours or delivery.";
  }
}

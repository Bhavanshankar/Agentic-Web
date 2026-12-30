// Deterministic relays for already-grounded results. These avoid a second
// model round-trip when the front agent has only fetched authoritative data
// or has delegated to an agent that already produced a verified answer.
const dollars = (value) => `$${Number(value).toFixed(2)}`;
const list = (values) => (Array.isArray(values) && values.length ? values.join(", ") : "none listed");

function categoryFromQuestion(request) {
  const text = String(request ?? "").toLowerCase();
  if (/\bpastr(?:y|ies)\b/.test(text)) return "pastry";
  if (/\b(bread|breads|loaf|loaves|sourdough|rye)\b/.test(text)) return "bread";
  if (/\b(drink|drinks|coffee|tea|latte|flat\s+white)\b/.test(text)) return "drink";
  if (/\b(dessert|desserts|brownie|tart)\b/.test(text)) return "dessert";
  if (/\b(savory|savoury|quiche)\b/.test(text)) return "savory";
  return null;
}

export function formatBakeryRead(args, data, request = "") {
  if (data?.ok !== true) return null;

  if (args?.scope === "menu" && Array.isArray(data.menu)) {
    const category = categoryFromQuestion(request) ?? args.category ?? null;
    const items = category ? data.menu.filter((item) => item.category === category) : data.menu;
    if (!items.length) return "No listed menu items match those filters.";
    const showAllergens = /allerg|ingredient|contain/i.test(request);
    const shown = items.map((item) => {
      const lines = [`- **${item.name}** — ${dollars(item.price)} · ${item.available ? "available" : "sold out"}`];
      if (item.dietary?.length) lines.push(`  Dietary: ${list(item.dietary)}.`);
      if (showAllergens) lines.push(`  Allergens: ${list(item.allergens)}.`);
      else if (item.description) lines.push(`  ${item.description}`);
      return lines.join("\n");
    });
    if (showAllergens) shown.push("If you have a severe allergy, please confirm with bakery staff.");
    return `Here’s what the bakery site lists:\n\n${shown.join("\n\n")}`;
  }

  if (args?.scope === "cart" && data.cart) {
    const cart = data.cart;
    if (!cart.lines?.length) return "Your bag is empty.";
    const lines = cart.lines.map((line) => `- ${line.quantity} × ${line.name} — ${dollars(line.line_total)}`);
    lines.push(`Subtotal: ${dollars(cart.subtotal)}.`);
    if (cart.delivery_fee_if_delivery > 0) lines.push(`Delivery fee, if you choose delivery: ${dollars(cart.delivery_fee_if_delivery)}.`);
    return `Your bag:\n\n${lines.join("\n")}`;
  }

  if (args?.scope === "shop" && data.shop) {
    const shop = data.shop;
    const hours = (shop.hours ?? []).map((row) => `- ${row.days}: ${row.open && row.close ? `${row.open}–${row.close}` : "closed"}`);
    const delivery = shop.delivery;
    const limitations = /pay|card|discount|coupon|cake|reserv|cancel|email|text/i.test(request)
      ? `This site cannot ${list(shop.cannot_do)}.`
      : "";
    return [
      `${shop.name}: ${shop.address}.`,
      shop.phone ? `Phone: ${shop.phone}.` : "",
      hours.length ? `Hours:\n${hours.join("\n")}` : "",
      delivery ? `Delivery: ${dollars(delivery.fee)} fee, free over ${dollars(delivery.free_over)}, ${dollars(delivery.minimum)} minimum, within ${delivery.radius_miles} miles.` : "",
      Number.isFinite(shop.pickup_ready_minutes) ? `Pickup is usually ready in about ${shop.pickup_ready_minutes} minutes.` : "",
      limitations,
    ].filter(Boolean).join("\n\n");
  }
  return null;
}

export function directHandoffAnswer(tool, out) {
  if (out?.status !== "succeeded") return null;
  if (tool?.kind !== "agent" && tool?.kind !== "peer") return null;
  const answer = out.result?.answer;
  return typeof answer === "string" && answer.trim()
    ? { text: answer.trim(), verified: out.result?.verified !== false }
    : null;
}

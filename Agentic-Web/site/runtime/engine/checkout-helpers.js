const money = (value) => `$${Number(value ?? 0).toFixed(2)}`;

export function isDeliveryCheckoutRequest(text = "") {
  return /\b(deliver(?:y)?|ship(?:ping)?|drop\s+off)\b/i.test(String(text));
}

export function isFulfillmentOnlyRequest(text = "", action = "") {
  const value = String(text);
  const checkout = /\b(check\s*out|place\s+(?:my\s+)?order|order\s+(?:this|it|my)|deliver(?:y)?|pick\s*up|collect)\b/i.test(value);
  const cartChange = action === "add_to_cart"
    ? /\b(add|put|include|another|buy|increase)\b/i.test(value)
    : action === "update_cart"
      ? /\b(remove|delete|change|update|increase|decrease|take\s+off|set\s+quantity)\b/i.test(value)
      : false;
  return checkout && !cartChange;
}

export function formatDeliveryEligibility(checkout) {
  if (checkout?.cart_empty || checkout?.item_count === 0) {
    return "Your bag is empty. Add an item before starting delivery checkout. This check did not change your bag or place an order.";
  }
  const current = Number(checkout?.current_subtotal);
  const minimum = Number(checkout?.minimum_subtotal);
  const remaining = Number(checkout?.amount_remaining);
  if (![current, minimum, remaining].every(Number.isFinite)) return null;
  return `Delivery needs a minimum subtotal of ${money(minimum)}. Your current bag subtotal is ${money(current)}, so add at least ${money(remaining)} more before continuing. This checkout check did not change your bag or place an order.`;
}

const CHECKOUT_FIELDS = Object.freeze({
  name: { id: "customer_name", label: "Full name", type: "text", required: true },
  customer_name: { id: "customer_name", label: "Full name", type: "text", required: true },
  fulfillment: { id: "fulfillment", label: "Pickup or delivery", type: "choice", options: ["pickup", "delivery"], required: true },
  address: { id: "address", label: "Street address", type: "text", required: false },
});

export function normalizeCheckoutForm(args = {}) {
  const input = Array.isArray(args.fields) ? args.fields : [];
  const fields = [];
  const seen = new Set();
  const omitted = [];
  for (const field of input) {
    const key = String(field?.id ?? "").trim().toLowerCase();
    const normalized = CHECKOUT_FIELDS[key];
    if (!normalized) {
      omitted.push(key || "unnamed field");
      continue;
    }
    if (seen.has(normalized.id)) continue;
    seen.add(normalized.id);
    fields.push({ ...normalized, required: normalized.id === "address" ? field.required === true : normalized.required });
  }
  if (!fields.length) fields.push(...[
    { ...CHECKOUT_FIELDS.customer_name },
    { ...CHECKOUT_FIELDS.fulfillment },
    { ...CHECKOUT_FIELDS.address },
  ]);
  return {
    form: {
      type: "form",
      id: args.id,
      title: "Checkout details",
      purpose: "This demo checkout accepts your name, pickup or delivery, and a delivery address when needed. It does not schedule a preferred delivery time.",
      fields,
    },
    omitted,
  };
}

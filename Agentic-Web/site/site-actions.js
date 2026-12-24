// Registers Lumen Lane Bakery's operations with the agent runtime.
// agent-manifest.json names this module in "actions.module"; only the names in
// "actions.agentTools" become model tools, exposed as website_<name>.
//
// Each action is a thin wrapper over BakeryService, the SAME object the page's
// own buttons use, so the assistant cannot bypass the site's business rules
// (FR-ACT-007). The runtime validates arguments against inputSchema before
// execute() runs and asks the visitor to confirm every write or irreversible action.
import { menuIds, DIETARY_TAGS, CATEGORIES } from "./js/bakery-data.js";

/** Build the action definitions for a given service instance (used by tests/eval too). */
export function createSiteActions(service) {
  return [
    {
      name: "get_bakery_info",
      effect: "read",
      description:
        "Read current, authoritative bakery data: the menu (ids, prices in dollars, dietary tags, allergens, availability), the cart with its version, the latest demo order, and shop facts (address, phone, opening hours, delivery rules, what the site cannot do). " +
        "Use scope to fetch only what you need. Call it in every turn that needs these facts — the visitor can also change the cart on the page.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["scope"],
        properties: {
          scope: { type: "string", enum: ["menu", "cart", "shop", "checkout", "all"], description: "Which part of the site state to read. Use checkout to check delivery eligibility without reading customer/order details." },
          dietary: { type: "array", items: { type: "string", enum: [...DIETARY_TAGS] }, maxItems: 5, uniqueItems: true, description: "Optional menu filter: every listed tag must apply." },
          category: { type: "string", enum: [...CATEGORIES], description: "Optional menu filter." },
        },
      },
      execute: (args) => service.agentState(args),
    },
    {
      name: "add_to_cart",
      effect: "write",
      preview: ({ item_id, quantity }) => service.previewAddItem(item_id, quantity),
      description: "Add a quantity of one menu item to the visible cart (other lines stay). Only when the visitor asks. Use an item_id from website_get_bakery_info. Returns the cart and its new version, or ok:false with a reason. Does not place an order.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["item_id", "quantity"],
        properties: {
          item_id: { type: "string", enum: menuIds(), description: "Menu item id." },
          quantity: { type: "integer", minimum: 1, maximum: 20, description: "How many to add." },
        },
      },
      execute: ({ item_id, quantity }) => service.addItem(item_id, quantity),
    },
    {
      name: "update_cart",
      effect: "write",
      preview: ({ items }) => service.previewSetQuantities(items),
      description: "Set the exact quantity of one or more cart lines; quantity 0 removes the item. Lines not listed stay unchanged. Only when the visitor asks. Returns the cart and its new version, or ok:false with a reason.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["items"],
        properties: {
          items: {
            type: "array",
            minItems: 1,
            maxItems: 12,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["item_id", "quantity"],
              properties: {
                item_id: { type: "string", enum: menuIds() },
                quantity: { type: "integer", minimum: 0, maximum: 20 },
              },
            },
          },
        },
      },
      execute: ({ items }) => service.setQuantities(items),
    },
    {
      name: "place_demo_order",
      effect: "irreversible",
      demo: true,
      versionField: "expected_version",
      description:
        "Place a DEMO order for the whole current cart. Needs the visitor's name, pickup or delivery, and a street address for delivery — if any is missing, collect it with render_form first. " +
        "In the same turn, first call website_get_bakery_info with scope \"cart\" and pass its version as expected_version. The browser shows the visitor a review dialog and only runs this if they approve. No payment is taken.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["customer_name", "fulfillment", "expected_version"],
        properties: {
          customer_name: { type: "string", minLength: 2, maxLength: 60, description: "The name the visitor gave." },
          fulfillment: { type: "string", enum: ["pickup", "delivery"] },
          address: { type: "string", minLength: 5, maxLength: 120, description: "Street address, delivery only." },
          expected_version: { type: "integer", minimum: 1, description: "Cart version from website_get_bakery_info in this turn." },
        },
      },
      preview: (args) => service.previewOrder(args),
      execute: (args) => service.placeDemoOrder(args),
    },
  ];
}

/** Wrap the same action contracts around the authoritative same-origin API. */
export function createRemoteSiteActions(client) {
  return createSiteActions(client.local).map((action) => {
    if (action.effect === "read") return { ...action, execute: (args) => client.agentState(args) };
    return {
      ...action,
      preview: async (args) => {
        const prepared = await client.previewAction(action.name, args);
        return { ...prepared.preview, server_proposal_id: prepared.proposalId };
      },
      execute: async (_args, { proposalId } = {}) => {
        if (!proposalId) return { ok: false, reason: "This action has no unexpired server proposal. Review it again." };
        return client.commitProposal(proposalId);
      },
    };
  });
}

/** Called by the runtime facade (manifest actions.module) in the browser. */
export async function registerActions(registry) {
  const { bakery } = await import("./js/app-instance.js");
  await bakery.ready;
  if (bakery.readyError) throw bakery.readyError;
  for (const action of createRemoteSiteActions(bakery)) registry.register(action);
  registry.setStateVersionProvider(() => bakery.version);
}

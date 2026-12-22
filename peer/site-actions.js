// Riverbend Community Events' OWN site action. It only exists on the peer's
// origin. When the bakery loads the riverbend_events network into its browser
// runtime, this action is NOT available there (FR-PEER-007): cross-site action
// transport is outside the MVP profile.
const registrations = [];

export async function registerActions(registry) {
  registry.register({
    name: "register_for_event",
    effect: "write",
    description: "Register interest in a free community event (demo, in memory).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["event"],
      properties: { event: { type: "string", maxLength: 80 } },
    },
    execute: ({ event }) => {
      registrations.push({ event, at: new Date().toISOString() });
      return { ok: true, summary: `Interest registered for ${event} (demo).` };
    },
  });
}

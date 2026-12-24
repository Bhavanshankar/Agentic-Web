import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = path.resolve(process.env.AUDIT_LOG_DIR ?? path.join(root, "data", "audit"), "audit.jsonl");
const columns = ["occurred_at", "session_ref", "channel", "action", "effect", "outcome", "state_version", "duration_ms", "reason_code"];
const allowed = {
  channel: new Set(["assistant_proposal", "site_control", "checkout_form"]),
  action: new Set(["add_to_cart", "update_cart", "place_demo_order"]),
  effect: new Set(["write", "irreversible"]),
  outcome: new Set(["accepted", "refused"]),
  reason_code: new Set(["STALE_STATE", "BUSINESS_RULE"]),
};

let text;
try {
  text = await readFile(file, "utf8");
} catch (error) {
  if (error.code === "ENOENT") {
    console.log(`No audit log found at ${file}`);
    process.exit(0);
  }
  throw error;
}

console.log(columns.join("\t"));
for (const line of text.split(/\r?\n/)) {
  if (!line) continue;
  try {
    const event = JSON.parse(line);
    if (event.schema_version !== 1) throw new Error("Unsupported event schema");
    const safe = {
      occurred_at: typeof event.occurred_at === "string" && Number.isFinite(Date.parse(event.occurred_at)) ? new Date(event.occurred_at).toISOString() : "",
      session_ref: typeof event.session_ref === "string" && /^[a-f0-9]{24}$/.test(event.session_ref) ? event.session_ref : "",
      channel: allowed.channel.has(event.channel) ? event.channel : "",
      action: allowed.action.has(event.action) ? event.action : "",
      effect: allowed.effect.has(event.effect) ? event.effect : "",
      outcome: allowed.outcome.has(event.outcome) ? event.outcome : "",
      state_version: Number.isSafeInteger(event.state_version) && event.state_version >= 0 ? event.state_version : "",
      duration_ms: Number.isSafeInteger(event.duration_ms) && event.duration_ms >= 0 ? event.duration_ms : "",
      reason_code: allowed.reason_code.has(event.reason_code) ? event.reason_code : "",
    };
    console.log(columns.map((key) => safe[key]).join("\t"));
  } catch {
    console.warn("Skipped one malformed audit line.");
  }
}

// Error vocabulary for the whole runtime.
// Every failure the runtime can produce has a stable code, so the UI, the trace,
// the tests and the eval harness can all reason about failures the same way.
import { redactString } from "./redact.js";

export const ErrorCode = Object.freeze({
  NETWORK_LOAD: "NETWORK_LOAD",
  NETWORK_INVALID: "NETWORK_INVALID",
  MANIFEST_INVALID: "MANIFEST_INVALID",
  PROVIDER: "PROVIDER",
  PROVIDER_AUTH: "PROVIDER_AUTH",
  RATE_LIMIT: "RATE_LIMIT",
  MISSING_KEY: "MISSING_KEY",
  CORS: "CORS",
  SCHEMA: "SCHEMA",
  PERMISSION: "PERMISSION",
  PEER_DENIED: "PEER_DENIED",
  CONSENT_DECLINED: "CONSENT_DECLINED",
  TIMEOUT: "TIMEOUT",
  BUDGET: "BUDGET",
  CYCLE: "CYCLE",
  TOOL: "TOOL",
  STALE_STATE: "STALE_STATE",
  CANCELLED: "CANCELLED",
  UNKNOWN_OUTCOME: "UNKNOWN_OUTCOME",
  ACTION_REFUSED: "ACTION_REFUSED",
  PREVIEW_FAILED: "PREVIEW_FAILED",
  DELIVERY_MINIMUM: "DELIVERY_MINIMUM",
  CHECKOUT_PREFLIGHT_FAILED: "CHECKOUT_PREFLIGHT_FAILED",
  INTENT_MISMATCH: "INTENT_MISMATCH",
  INPUT_REJECTED: "INPUT_REJECTED",
});

const FRIENDLY = {
  NETWORK_LOAD: "The agent network could not be loaded.",
  NETWORK_INVALID: "The agent network definition is invalid, so it was not run.",
  MANIFEST_INVALID: "The site's agent-manifest.json is invalid.",
  PROVIDER: "The AI provider returned an error.",
  PROVIDER_AUTH: "The AI provider rejected the credentials.",
  RATE_LIMIT: "The AI provider is rate-limiting requests.",
  MISSING_KEY: "No API key is configured.",
  CORS: "The browser could not reach the AI provider.",
  SCHEMA: "A tool call had invalid arguments and was not run.",
  PERMISSION: "That operation is not permitted.",
  PEER_DENIED: "That website is not on this site's list of approved partners.",
  CONSENT_DECLINED: "You declined sharing with the other website.",
  TIMEOUT: "The request took too long and was stopped.",
  BUDGET: "The request exceeded its safety budget and was stopped.",
  CYCLE: "A loop between agent networks was detected and stopped.",
  TOOL: "A tool failed.",
  STALE_STATE: "The page changed before the action ran, so it was not executed.",
  CANCELLED: "Stopped.",
  UNKNOWN_OUTCOME: "The outcome is unknown; please check the page.",
  ACTION_REFUSED: "The website refused this action.",
  PREVIEW_FAILED: "The site could not prepare the action for review.",
  DELIVERY_MINIMUM: "Delivery has not reached the minimum subtotal.",
  CHECKOUT_PREFLIGHT_FAILED: "The current checkout eligibility could not be checked.",
  INTENT_MISMATCH: "That cart change does not match the request.",
  INPUT_REJECTED: "The message could not be sent.",
};

/** Base error type. `retryable` tells the Retry decorator whether a retry is safe. */
export class AgenticError extends Error {
  constructor(code, message, { details = undefined, retryable = false, cause = undefined } = {}) {
    super(message);
    this.name = "AgenticError";
    this.code = code;
    this.details = details;
    this.retryable = retryable;
    if (cause) this.cause = cause;
  }
}

/** Human-readable, secret-free message for the visitor (FR-RUN-007, FR-ADM-003). */
export function toUserMessage(err) {
  if (err instanceof AgenticError) {
    const head = FRIENDLY[err.code] ?? "Something went wrong.";
    const detail = redactString(String(err.message ?? "")).slice(0, 400);
    return detail && detail !== head ? `${head} ${detail}` : head;
  }
  return `Unexpected error: ${redactString(String(err?.message ?? err)).slice(0, 300)}`;
}

/** Envelope returned to a model when a tool could not run. Nothing ran. */
export function toToolError(err) {
  const code = err instanceof AgenticError ? err.code : ErrorCode.TOOL;
  return {
    status: code === ErrorCode.UNKNOWN_OUTCOME ? "unknown" : "error",
    error: { code, message: redactString(String(err?.message ?? err)).slice(0, 500) },
  };
}

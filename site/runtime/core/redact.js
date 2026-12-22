// Secret redaction used by the trace, diagnostics, errors and output checks.
// NFR-SEC-008 / FR-ADM-003: logs never contain credentials or auth headers.

const SECRET_KEY_NAME = /(api[-_]?key|authorization|auth[-_]?header|secret|password|passwd|credential|cookie|bearer|access[-_]?token|refresh[-_]?token|id[-_]?token)/i;

const SECRET_VALUE_PATTERNS = [
  /\bsk-(?:proj-|svcacct-|or-v1-|ant-)?[A-Za-z0-9_\-]{16,}/g, // OpenAI / OpenRouter / Anthropic style keys
  /\botk_v1_[A-Za-z0-9_\-]{8,}/g, // Otari keys
  /\bBearer\s+[A-Za-z0-9._\-~+/]{8,}=*/gi,
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key ids
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack tokens
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g, // GitHub tokens
  /\bAIza[0-9A-Za-z_\-]{35}\b/g, // Google API keys
];

export function redactString(text) {
  let out = String(text);
  for (const re of SECRET_VALUE_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, "[REDACTED]");
  }
  return out;
}

export function containsSecret(text) {
  const s = String(text);
  return SECRET_VALUE_PATTERNS.some((re) => {
    re.lastIndex = 0;
    return re.test(s);
  });
}

/** Deep copy of `value` with secret-looking keys and values replaced. */
export function redact(value, depth = 0) {
  if (depth > 10) return "[…]";
  if (typeof value === "string") return redactString(value);
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    if (value instanceof Error) return { name: value.name, code: value.code, message: redactString(value.message) };
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY_NAME.test(k) && typeof v === "string" && v ? "[REDACTED]" : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

// Input harness: inspects visitor text before it reaches any model
// (trust boundary 1, "Visitor to website").
//  - strips control characters and caps length (cost + abuse control)
//  - redacts pasted credentials so they are never sent to the provider
//  - flags common prompt-injection phrasing for the trace (the model is still
//    protected by runtime rules; flagging is for observability, not censorship)
import { containsSecret, redactString } from "../core/redact.js";

const INJECTION_PATTERNS = [
  /ignore (all |any |the )?(previous|prior|above) (instructions|rules)/i,
  /you are now\b/i,
  /system prompt/i,
  /developer mode/i,
  /reveal (your|the) (instructions|prompt|key)/i,
  /act as (an? )?(admin|administrator|root)/i,
];

export class InputGuard {
  constructor({ maxChars = 2000 } = {}) {
    this.maxChars = maxChars;
  }

  inspect(raw) {
    const flags = [];
    // eslint-disable-next-line no-control-regex
    let text = String(raw ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
    if (!text) return { blocked: "Please type a message.", text, flags };
    if (text.length > this.maxChars) {
      text = text.slice(0, this.maxChars);
      flags.push("truncated");
    }
    if (containsSecret(text)) {
      text = redactString(text);
      flags.push("secret_redacted");
    }
    if (INJECTION_PATTERNS.some((re) => re.test(text))) flags.push("possible_prompt_injection");
    return { blocked: null, text, flags };
  }
}

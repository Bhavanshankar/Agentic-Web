// Output harness: checks every agent answer BEFORE it reaches the visitor or the
// parent agent. This is the main anti-hallucination / anti-drift control.
//
// FactLedger collects everything the model was allowed to know during this
// request: tool results, the visitor's own words and (for data-only peer agents)
// their published instructions. OutputRules are GoF STRATEGY objects; each one
// looks for one kind of unsupported claim (FR-GRD-002/005, NFR-USA-001).
import { containsSecret, redactString } from "../core/redact.js";

const MONEY_RE = /\$\s?(\d{1,5}(?:,\d{3})*(?:\.\d{1,2})?)/g;
const ID_RE = /\b(?:DEMO|ORD|RB)-[A-Z0-9]{4,}\b/g;
const CLAIM_RE = /\b(order|booking|reservation|purchase|payment)\b[^.!?\n]{0,50}\b(placed|confirmed|submitted|completed|booked|processed|charged|paid)\b/gi;
// Negated or conditional sentences ("no order was placed", "once your order is placed") are not claims.
const NEGATION_RE = /\b(no|not|never|cannot|can't|didn't|wasn't|isn't|hasn't|won't|declined|unable|without|before|once|when|if|after|until)\b|n't\b/i;

const toCents = (s) => Math.round(Number(String(s).replace(/,/g, "")) * 100);

export class FactLedger {
  #cents = new Set();
  #ids = new Set();
  #succeededEffects = new Set();

  addText(text) {
    const s = String(text ?? "");
    for (const m of s.matchAll(MONEY_RE)) this.#cents.add(toCents(m[1]));
    for (const m of s.matchAll(/\b\d{1,5}(?:\.\d{1,2})?\b/g)) this.#cents.add(toCents(m[0]));
    for (const m of s.matchAll(ID_RE)) this.#ids.add(m[0]);
  }

  addData(value, depth = 0) {
    if (depth > 12 || value === null || value === undefined) return;
    if (typeof value === "number" && Number.isFinite(value)) this.#cents.add(Math.round(value * 100));
    else if (typeof value === "string") this.addText(value);
    else if (Array.isArray(value)) value.forEach((v) => this.addData(v, depth + 1));
    else if (typeof value === "object") Object.values(value).forEach((v) => this.addData(v, depth + 1));
  }

  recordReceipt(receipt) {
    if (receipt?.status === "succeeded" && receipt.effect) this.#succeededEffects.add(receipt.effect);
  }

  hasCents(c) {
    return this.#cents.has(c);
  }
  hasId(id) {
    return this.#ids.has(id);
  }
  hasSucceededEffect(effect) {
    return this.#succeededEffects.has(effect);
  }
}

export class MoneyGroundingRule {
  name = "money_grounding";
  check(text, ledger) {
    const v = [];
    for (const m of text.matchAll(MONEY_RE)) {
      if (!ledger.hasCents(toCents(m[1]))) v.push({ rule: this.name, value: m[0], message: `the amount ${m[0]} does not appear in any tool result` });
    }
    return v;
  }
}

export class IdentifierGroundingRule {
  name = "identifier_grounding";
  check(text, ledger) {
    return [...text.matchAll(ID_RE)]
      .filter((m) => !ledger.hasId(m[0]))
      .map((m) => ({ rule: this.name, value: m[0], message: `the reference ${m[0]} was not returned by any tool` }));
  }
}

/** "Your order has been placed" is only allowed after a successful consequential receipt. */
export class TransactionClaimRule {
  name = "transaction_claim";
  check(text, ledger) {
    if (ledger.hasSucceededEffect("irreversible")) return [];
    const v = [];
    for (const sentence of text.split(/(?<=[.!?\n])/)) {
      CLAIM_RE.lastIndex = 0;
      if (CLAIM_RE.test(sentence) && !NEGATION_RE.test(sentence)) {
        v.push({ rule: this.name, value: sentence.trim(), message: "claims a transaction happened but no consequential action succeeded" });
      }
    }
    return v;
  }
}

export class SecretLeakRule {
  name = "secret_leak";
  check(text) {
    return containsSecret(text) ? [{ rule: this.name, value: "[secret]", message: "the answer contains something that looks like a credential" }] : [];
  }
}

export class EmptyAnswerRule {
  name = "empty_answer";
  check(text) {
    return text.trim() ? [] : [{ rule: this.name, value: "", message: "the answer is empty" }];
  }
}

export class OutputValidator {
  constructor(rules = [new EmptyAnswerRule(), new SecretLeakRule(), new MoneyGroundingRule(), new IdentifierGroundingRule(), new TransactionClaimRule()]) {
    this.rules = rules;
  }

  validate(text, ledger) {
    const violations = this.rules.flatMap((r) => r.check(String(text ?? ""), ledger));
    return { ok: violations.length === 0, violations };
  }

  /** Last line of defence after a failed repair: neutralize unsupported content. */
  sanitize(text, violations) {
    let out = redactString(String(text ?? ""));
    const notes = [];
    for (const v of violations) {
      if (v.rule === "money_grounding" || v.rule === "identifier_grounding") {
        out = out.split(v.value).join("[unverified]");
        notes.push(v.value);
      }
      if (v.rule === "transaction_claim") out = out.split(v.value).join("[Removed: unverified claim that a transaction happened.]");
    }
    if (!out.trim()) out = "I'm sorry — I couldn't produce a verified answer. Please try rephrasing.";
    if (notes.length) out += `\n\n⚠ Harness notice: ${notes.length} value(s) could not be verified against the website's data and were hidden.`;
    return out;
  }
}

export function repairPrompt(violations) {
  return (
    "[Runtime harness] Your previous answer failed verification and was NOT shown to the visitor:\n" +
    violations.map((v) => `- ${v.message}`).join("\n") +
    "\nRewrite the answer using ONLY facts from tool results in this conversation. " +
    "If a fact is not available, say it is unavailable. Do not claim anything happened unless a tool result says it succeeded."
  );
}

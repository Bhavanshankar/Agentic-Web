// The visitor-facing agent interface (FR-UI-001..007, FR-LLM-001..007,
// FR-RUN-008, NFR-USA-001..005, NFR-ACC-001..004). It is an OBSERVER of the
// runtime's event bus: trace, activity, usage and provider events update the UI.
import { h, renderRichText, money } from "./dom.js";
import { PROVIDER_PRESETS, RECOMMENDED, ProviderFactory } from "../llm/provider-factory.js";
import { loadSettings, saveSettings, clearSettings } from "./settings-store.js";
import { runSelfTest } from "../harness/self-test.js";

const TRACE_LABEL = {
  request: (e) => `📨 request ${e.status ?? ""} — ${e.modelCalls ?? 0} model calls, ${e.toolCalls ?? 0} tool calls, ${e.durationMs ?? 0} ms`,
  agent: (e) => `🤖 agent ${e.agent}${e.peer ? " (partner)" : ""} ${e.status}${e.verified === false ? " · output sanitized" : ""} · ${e.durationMs} ms`,
  model_call: (e) => `🧠 ${e.model} ${e.status}${e.fromCache ? " (cache hit, $0)" : ""} · ${e.tokensIn ?? 0}/${e.tokensOut ?? 0} tokens${e.costUsd ? ` · ≈$${e.costUsd}` : ""} · ${e.durationMs} ms${e.toolCalls?.length ? ` → ${e.toolCalls.join(", ")}` : ""}`,
  fast_answer: (e) => `⚡ grounded answer returned after ${e.tool} (skipped extra model round-trip)`,
  tool_call: (e) => `🔧 ${e.tool} → ${e.status}${e.code ? ` (${e.code})` : ""}${e.confirmation ? ` · proposal ${e.confirmation}` : ""}${e.duplicate ? " · duplicate, not re-run" : ""} · ${e.durationMs} ms`,
  confirmation_requested: (e) => `✋ review dialog shown for ${e.tool}`,
  confirmation_approved: (e) => `✅ visitor approved ${e.tool}`,
  confirmation_rejected: (e) => `🚫 visitor rejected ${e.tool}`,
  action_refused: (e) => `⛔ ${e.tool ?? "action"} refused${e.code ? ` (${e.code})` : ""}`,
  cart_write_blocked: (e) => `🛡 blocked ${e.tool}: checkout request did not ask for a cart change`,
  checkout_preflight: (e) => `🧾 delivery eligibility checked ${e.status} · ${e.durationMs} ms`,
  checkout_blocked: (e) => `🛑 delivery checkout stopped below the minimum${e.minimum ? ` (${money(e.minimum)})` : ""}`,
  checkout_preflight_failed: () => "⚠ delivery eligibility could not be checked; no form opened",
  consent: (e) => `🌐 consent for ${e.origin}: ${e.decision}`,
  peer_policy: (e) => `🛡 peer policy ${e.origin}: ${e.allowed ? "allowed" : "DENIED"} (${e.reason})`,
  peer_start: (e) => `🔗 running partner network ${e.network} locally (private fields passed: ${e.slyFields?.length ?? 0})`,
  peer_router_ignored: (e) => `🛡 ignored LLM router declared by ${e.origin}`,
  harness_violation: (e) => `⚠ harness check failed in ${e.agent}: ${e.violations?.map((v) => v.rule).join(", ")} — asking the model to repair`,
  harness_sanitized: (e) => `🧹 unverified content hidden in ${e.agent} (${e.rules?.join(", ")})`,
  schema_rejected: (e) => `⛔ invalid arguments for ${e.tool} rejected`,
  tool_denied: (e) => `⛔ unknown tool "${e.tool}" refused`,
  stale_state: (e) => `⏳ stale state for ${e.tool}: prepared v${e.prepared}, live v${e.live} — not run`,
  idempotent_replay: (e) => `♻ duplicate of ${e.tool} not executed again`,
  receipt: (e) => `🧾 receipt ${e.action}: ${e.status} (${e.requestId})`,
  request_failed: (e) => `❌ ${e.code}: ${e.message}`,
  model_retry: (e) => `🔁 retry ${e.attempt} after ${e.code} (${e.delayMs} ms)`,
  provider_selected: (e) => `⚙ provider: ${e.label} · ${e.model}`,
  input_flags: (e) => `🔎 input flags: ${e.flags?.join(", ")}`,
  artifact_fetch: (e) => `📄 fetched ${e.url} ${e.status}`,
  runtime_init: (e) => `🚀 runtime ready: ${e.network ?? ""} (${e.status})`,
};

function micIcon() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(key, value);
  const capsule = document.createElementNS(ns, "rect");
  for (const [key, value] of Object.entries({ x: "9", y: "2", width: "6", height: "12", rx: "3" })) capsule.setAttribute(key, value);
  const stand = document.createElementNS(ns, "path");
  stand.setAttribute("d", "M5 10a7 7 0 0 0 14 0M12 17v5m-4 0h8");
  svg.append(capsule, stand);
  return svg;
}

const MASCOT_URL = new URL("../../assets/assistant-mascot.webp", import.meta.url).href;

export class AgentPanel {
  constructor({ root, launcher, runtime }) {
    this.root = root;
    this.launcher = launcher;
    this.runtime = runtime;
    this.busy = false;
    this.controller = null;
    this.build();
    this.prepareLocalSpeech();
    this.observe();
    this.updateProviderUI(runtime.provider.describe());
  }

  // ---------------------------------------------------------------- layout
  build() {
    const rt = this.runtime;
    const entry = rt.manifest.networks.find((n) => n.name === rt.network.name) ?? {};
    const assistantIcon = () => h("span", { class: "oaw-assistant-icon", "aria-hidden": "true" }, h("img", { src: MASCOT_URL, alt: "" }));
    this.chip = h("button", { type: "button", class: "oaw-chip", onclick: () => this.openSettings(), "aria-label": "AI provider settings" });
    this.activityBtn = h("button", { type: "button", class: "oaw-icon", "aria-expanded": "false", "aria-controls": "oaw-activity", onclick: () => this.toggleActivity() }, "Activity");
    this.log = h("div", { class: "oaw-log", role: "log", "aria-live": "polite", "aria-relevant": "additions", "aria-label": "Conversation" });
    this.status = h("div", { class: "oaw-status", role: "status", "aria-live": "polite" });
    this.disclosure = h("p", { class: "oaw-disclosure", role: "note" });
    this.input = h("textarea", { id: "oaw-input", rows: "2", maxlength: "2000", placeholder: "Ask about the menu, your cart, or local events…", autocomplete: "off" });
    this.voiceBtn = h("button", { type: "button", class: "oaw-btn oaw-voice-btn", "aria-label": "Speak a message", "aria-pressed": "false", title: "Speak a message; review the transcript before sending", onclick: () => this.toggleVoiceInput() }, micIcon());
    this.voiceBtn.disabled = !(window.SpeechRecognition || window.webkitSpeechRecognition);
    if (this.voiceBtn.disabled) this.voiceBtn.title = "Voice input is unavailable in this browser";
    this.sendBtn = h("button", { type: "submit", class: "oaw-btn oaw-btn-primary" }, "Send");
    this.stopBtn = h("button", { type: "button", class: "oaw-btn", hidden: true, onclick: () => this.controller?.abort() }, "Stop");
    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        this.form.requestSubmit();
      }
    });
    this.form = h(
      "form",
      { class: "oaw-composer", onsubmit: (e) => (e.preventDefault(), this.submit(this.input.value)) },
      h("label", { for: "oaw-input", class: "oaw-sr" }, "Message to the assistant"),
      h("div", { class: "oaw-composer-input" }, this.input, h("span", { class: "oaw-voice-note" }, "Speech may use your browser’s voice service. Review the text before sending.")),
      h("div", { class: "oaw-composer-actions" }, this.voiceBtn, this.stopBtn, this.sendBtn),
    );
    this.suggestions = h(
      "div",
      { class: "oaw-suggest", id: "oaw-suggestions", role: "group", "aria-label": "Sample questions" },
      (entry.sample_queries ?? []).map((q) => h("button", { type: "button", class: "oaw-suggestion", onclick: () => this.submit(q) }, q)),
    );
    this.suggestionsHidden = false;
    this.suggestionsToggle = h("button", {
      type: "button",
      class: "oaw-suggestions-toggle",
      "aria-expanded": "true",
      "aria-controls": "oaw-suggestions",
      onclick: () => this.toggleSuggestions(),
    }, "Hide sample questions");
    const suggestionTray = h(
      "div",
      { class: "oaw-suggestions-tray" },
      h("div", { class: "oaw-suggestions-controls" }, this.suggestionsToggle),
      this.suggestions,
    );

    this.cost = h("p", { class: "oaw-cost" }, "No model calls yet.");
    this.traceList = h("ol", { class: "oaw-trace", "aria-label": "Agent activity log" });
    this.selfTestOut = h("ol", { class: "oaw-selftest" });
    this.adminList = h("div", { class: "oaw-admin" });
    this.activity = h(
      "aside",
      { id: "oaw-activity", class: "oaw-activity", hidden: true, "aria-label": "Activity and diagnostics" },
      h("h3", {}, "Cost & usage"),
      this.cost,
      h("h3", {}, "Live activity"),
      this.traceList,
      h("h3", {}, "Administration"),
      h("p", { class: "oaw-small" }, "Turn individual tools or partner sites off without changing the website (FR-ADM-005)."),
      this.adminList,
      h("h3", {}, "Diagnostics"),
      h(
        "div",
        { class: "oaw-row" },
        h("button", { type: "button", class: "oaw-btn", onclick: () => this.runSelfTest() }, "Run conformance self-test"),
        h("button", { type: "button", class: "oaw-btn", onclick: () => this.copyDiagnostics() }, "Copy diagnostics"),
        h("button", { type: "button", class: "oaw-btn", onclick: () => this.clearChat() }, "Clear conversation"),
      ),
      this.selfTestOut,
    );

    this.panel = h(
      "section",
      { class: "oaw-panel", id: "oaw-panel", hidden: true, "aria-labelledby": "oaw-title" },
      h(
        "header",
        { class: "oaw-head" },
        assistantIcon(),
        h("h2", { id: "oaw-title" }, rt.manifest.brand ?? "Assistant"),
        this.chip,
        h("div", { class: "oaw-head-actions" }, this.activityBtn, h("button", { type: "button", class: "oaw-icon", onclick: () => this.openSettings() }, "Settings"), h("button", { type: "button", class: "oaw-icon oaw-close", "aria-label": "Close assistant", title: "Close assistant", onclick: () => this.toggle(false) }, h("span", { "aria-hidden": "true" }, "×"))),
      ),
      this.disclosure,
      h("div", { class: "oaw-body" }, h("div", { class: "oaw-main" }, this.log, suggestionTray, this.status, this.form), this.activity),
    );
    this.panel.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) this.toggle(false);
    });
    this.root.append(this.panel);
    this.renderAdmin();

    this.launcher.disabled = false;
    this.launcher.replaceChildren(h("img", { src: MASCOT_URL, alt: "", "aria-hidden": "true" }));
    this.launcher.setAttribute("aria-label", "Open assistant");
    this.launcher.title = "Open assistant";
    this.launcher.classList.add("oaw-launcher-ready");
    this.launcher.setAttribute("aria-controls", "oaw-panel");
    this.launcher.setAttribute("aria-expanded", "false");
    this.launcher.addEventListener("click", () => this.toggle());
    this.say("assistant", renderRichText(`Hi! I can answer questions about ${rt.manifest.directory?.title ?? "this site"}, manage your cart, place a **demo** order (you'll review it first), and ask our partner about local events.`));
  }

  toggle(open = !this.panel.classList.contains("oaw-open")) {
    clearTimeout(this.panelCloseTimer);
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    this.panel.hidden = false;
    this.launcher.setAttribute("aria-expanded", String(open));
    this.launcher.setAttribute("aria-label", open ? "Close assistant" : "Open assistant");
    this.launcher.title = open ? "Close assistant" : "Open assistant";
    if (open) {
      requestAnimationFrame(() => this.panel.classList.add("oaw-open"));
      this.input.focus();
    } else {
      this.stopVoiceInput(true);
      this.panel.classList.remove("oaw-open");
      if (reduceMotion) this.panel.hidden = true;
      else this.panelCloseTimer = setTimeout(() => { this.panel.hidden = true; }, 240);
      this.launcher.focus();
    }
  }

  toggleActivity() {
    this.activity.hidden = !this.activity.hidden;
    this.activityBtn.setAttribute("aria-expanded", String(!this.activity.hidden));
    this.panel.classList.toggle("oaw-wide", !this.activity.hidden);
  }

  showActivity() {
    if (this.activity.hidden) this.toggleActivity();
    this.panel.classList.add("oaw-wide");
    this.traceList.lastElementChild?.scrollIntoView({ block: "nearest" });
  }

  toggleSuggestions(hidden = !this.suggestionsHidden) {
    this.suggestionsHidden = hidden;
    this.suggestions.hidden = hidden;
    this.suggestionsToggle.textContent = hidden ? "Show sample questions" : "Hide sample questions";
    this.suggestionsToggle.setAttribute("aria-expanded", String(!hidden));
  }

  // ---------------------------------------------------------------- observers
  observe() {
    const bus = this.runtime.bus;
    bus.on("trace", (e) => this.addTrace(e));
    bus.on("usage", (u) => {
      this.cost.textContent = `Session: ${u.calls} model calls · ${u.inputTokens} in / ${u.outputTokens} out tokens${u.cachedTokens ? ` (${u.cachedTokens} cached)` : ""} · ≈ $${u.usd.toFixed(5)} (estimate, paid to your provider)`;
    });
    bus.on("activity", (a) => {
      if (a.kind === "agent") this.lastActivity = `${a.peer ? "partner agent" : "agent"} ${a.agent}`;
      else if (a.kind === "model") this.lastActivity = `waiting for ${a.model} at ${a.provider}`;
      else if (a.kind === "tool") this.lastActivity = `tool ${a.tool}`;
    });
    bus.on("provider", (p) => this.updateProviderUI(p));
  }

  addTrace(e) {
    const label = TRACE_LABEL[e.type]?.(e) ?? `${e.type}`;
    this.traceList.append(h("li", { class: `oaw-t-${e.type}` }, h("time", {}, e.ts.slice(11, 19)), " ", label));
    if (e.type === "model_retry") this.lastActivity = `retrying model call (${e.code})`;
    while (this.traceList.childElementCount > 250) this.traceList.firstElementChild.remove();
    if (!this.activity.hidden) this.traceList.lastElementChild.scrollIntoView({ block: "nearest" });
  }

  updateProviderUI(p) {
    const simulated = p.simulated;
    this.chip.textContent = simulated ? "⚙ Demo mode (no AI)" : `⚙ ${p.label} · ${p.model}`;
    this.chip.classList.toggle("oaw-chip-demo", simulated);
    this.disclosure.textContent = simulated
      ? "Demo mode: answers come from a simple scripted simulator in your browser — not AI, and nothing leaves this page. Add your own AI key in Settings for real answers. All orders here are demonstrations: no payment, no delivery."
      : `Your messages and the website data needed to answer them are sent to ${p.label} (${new URL(p.baseUrl).origin}) using your own key. The key stays in this browser and is sent only there. All orders are demonstrations: no payment, no delivery.`;
  }

  renderAdmin() {
    const rt = this.runtime;
    this.adminList.replaceChildren();
    const toolNames = new Set();
    for (const a of rt.network.agents.values()) for (const c of a.children) if (c.kind !== "peer") toolNames.add(c.name);
    const peers = new Set();
    for (const a of rt.network.agents.values()) for (const c of a.children) if (c.kind === "peer") peers.add(c.origin);
    const row = (label, checked, onchange) => {
      const id = `oaw-adm-${label.replace(/[^a-z0-9]/gi, "-")}`;
      return h("label", { class: "oaw-check", for: id }, h("input", { type: "checkbox", id, checked, onchange: (e) => onchange(e.target.checked) }), " ", label);
    };
    for (const name of toolNames) this.adminList.append(row(name, !rt.disabledTools.has(name), (on) => rt.setToolEnabled(name, on)));
    for (const origin of peers) this.adminList.append(row(`partner ${origin}`, !rt.policy.disabled.has(origin), (on) => rt.setPeerEnabled(origin, on)));
  }

  // ---------------------------------------------------------------- conversation
  prepareLocalSpeech() {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (typeof Recognition?.available !== "function") return;
    const lang = navigator.language || document.documentElement.lang || "en-US";
    Recognition.available({ langs: [lang], processLocally: true })
      .then((state) => { this.localSpeechReady = state === "available"; })
      .catch(() => { this.localSpeechReady = false; });
  }

  toggleVoiceInput() {
    if (this.recognition) {
      this.recognition.stop();
      return;
    }
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition || this.busy) return;
    const recognition = new Recognition();
    this.recognition = recognition;
    const draft = this.input.value.trim();
    let heard = false;
    let failed = false;
    recognition.lang = navigator.language || document.documentElement.lang || "en-US";
    if (this.localSpeechReady && "processLocally" in recognition) recognition.processLocally = true;
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;
    this.voiceBtn.classList.add("oaw-listening");
    this.voiceBtn.setAttribute("aria-pressed", "true");
    this.voiceBtn.setAttribute("aria-label", "Stop voice input");
    this.voiceBtn.title = "Stop listening";
    this.status.textContent = "Listening… tap the microphone to stop.";
    recognition.onresult = (event) => {
      const transcript = Array.from(event.results, (result) => result[0]?.transcript ?? "").join(" ").trim();
      if (!transcript) return;
      heard = true;
      this.input.value = [draft, transcript].filter(Boolean).join(" ").slice(0, this.input.maxLength);
    };
    recognition.onerror = (event) => {
      failed = true;
      const policyAllows = document.permissionsPolicy?.allowsFeature?.("microphone") ?? document.featurePolicy?.allowsFeature?.("microphone");
      const blockedMessage = !window.isSecureContext
        ? "Voice input needs HTTPS or localhost. Open the bakery at http://localhost:8080."
        : policyAllows === false
          ? "This browser view blocks microphone access. Open the bakery directly in a browser tab."
          : "Allow the microphone for this site in your browser’s site settings, then try again.";
      const messages = { "not-allowed": blockedMessage, "service-not-allowed": "Speech recognition is unavailable in this browser. You can type your message instead.", "no-speech": "No speech was heard. Try again.", network: "The browser’s speech service is offline. Try another browser or type your message." };
      this.status.textContent = messages[event.error] ?? "Voice input stopped. Please try again.";
    };
    recognition.onend = () => {
      if (this.recognition !== recognition) return;
      this.recognition = null;
      this.voiceBtn.classList.remove("oaw-listening");
      this.voiceBtn.setAttribute("aria-pressed", "false");
      this.voiceBtn.setAttribute("aria-label", "Speak a message");
      this.voiceBtn.title = "Speak a message; review the transcript before sending";
      if (!failed) this.status.textContent = heard ? "Transcript ready. Review it, then press Send." : "Voice input stopped.";
      this.input.focus();
    };
    try { recognition.start(); } catch {
      this.stopVoiceInput(true);
      this.status.textContent = "Voice input could not start in this browser.";
    }
  }

  stopVoiceInput(abort = false) {
    const recognition = this.recognition;
    if (!recognition) return;
    this.recognition = null;
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
    try { abort ? recognition.abort() : recognition.stop(); } catch { /* already stopped */ }
    this.voiceBtn.classList.remove("oaw-listening");
    this.voiceBtn.setAttribute("aria-pressed", "false");
    this.voiceBtn.setAttribute("aria-label", "Speak a message");
    this.voiceBtn.title = "Speak a message; review the transcript before sending";
    this.status.textContent = "";
  }

  say(role, content, extra = {}) {
    const bubble = h("div", { class: `oaw-msg oaw-${role}`, ...extra }, h("span", { class: "oaw-sr" }, role === "user" ? "You said: " : "Assistant: "), content);
    this.log.append(bubble);
    bubble.scrollIntoView({ block: "end", behavior: "smooth" });
    return bubble;
  }

  async submit(raw) {
    const text = String(raw ?? "").trim();
    if (!text || this.busy) return;
    this.stopVoiceInput(true);
    this.input.value = "";
    this.say("user", h("p", {}, text));
    if (!this.suggestionsHidden) {
      this.toggleSuggestions(true);
      requestAnimationFrame(() => { this.log.scrollTop = this.log.scrollHeight; });
    }
    this.busy = true;
    this.sendBtn.disabled = true;
    this.stopBtn.hidden = false;
    this.controller = new AbortController();
    const started = Date.now();
    this.lastActivity = "starting";
    const tick = setInterval(() => {
      const s = ((Date.now() - started) / 1000).toFixed(1);
      if (Date.now() - started > 1000) this.status.textContent = `Working… ${this.lastActivity} (${s} s)`;
    }, 250);
    let res;
    try {
      res = await this.runtime.send(text, { signal: this.controller.signal });
    } finally {
      clearInterval(tick);
      this.status.textContent = "";
      this.busy = false;
      this.sendBtn.disabled = false;
      this.stopBtn.hidden = true;
      this.controller = null;
    }
    if (res.ok) this.renderAnswer(res);
    else {
      const bubble = this.say("error", h("p", {}, `⚠ ${res.error}`), { role: "alert" });
      bubble.append(h("button", { type: "button", class: "oaw-btn", onclick: () => this.showActivity() }, "Show request timings & retries"));
    }
    this.input.focus();
  }

  renderAnswer(res) {
    const badges = h("div", { class: "oaw-badges" });
    if (res.simulated) badges.append(h("span", { class: "oaw-badge oaw-badge-demo" }, "Simulated answer (demo mode)"));
    badges.append(
      res.verified
        ? h("span", { class: "oaw-badge oaw-badge-ok", title: "Every amount and reference in this answer was found in website data" }, "✓ Checked against site data")
        : h("span", { class: "oaw-badge oaw-badge-warn" }, "⚠ Some content could not be verified and was hidden"),
    );
    const parts = [badges, renderRichText(res.text)];
    for (const p of res.provenance ?? []) parts.push(h("p", { class: "oaw-provenance" }, `ℹ Includes information from partner network "${p.network}" at ${p.origin} — information only.`));
    for (const r of res.receipts ?? []) {
      if (r.effect === "read") continue;
      parts.push(this.receiptCard(r));
    }
    for (const w of res.widgets ?? []) if (w.type === "form") parts.push(this.formWidget(w));
    this.say("assistant", h("div", {}, parts));
  }

  receiptCard(r) {
    const map = {
      succeeded: r.effect === "irreversible" ? ["✅", "Website action completed: DEMO order recorded. No payment was taken and nothing will be delivered."] : ["🛒", "Website action completed: your cart on the page was updated."],
      refused: ["⛔", "The website refused this action — nothing changed."],
      unknown: ["❓", "Outcome unknown — please check the page. It will not be retried automatically."],
      error: ["⚠", "The website action failed — nothing changed."],
    };
    const [icon, text] = map[r.status] ?? ["•", r.status];
    return h("div", { class: `oaw-receipt oaw-receipt-${r.status}`, role: "group", "aria-label": "Action receipt" }, h("strong", {}, `${icon} ${text}`), h("div", { class: "oaw-small" }, `Receipt ${r.requestId} · ${r.action} · ${r.durationMs} ms`));
  }

  formWidget(w) {
    const inputs = [];
    const fieldEls = w.fields.map((f) => {
      const id = `oaw-${w.id}-${f.id}`;
      let control;
      if (f.type === "choice" && f.options?.length) {
        control = h("select", { id, name: f.id, required: f.required || undefined }, h("option", { value: "" }, "Choose…"), f.options.map((o) => h("option", { value: o }, o)));
      } else if (f.type === "textarea") control = h("textarea", { id, name: f.id, rows: "2", maxlength: "200", required: f.required || undefined });
      else control = h("input", { id, name: f.id, type: "text", maxlength: "120", required: f.required || undefined, autocomplete: "off" });
      inputs.push([f, control]);
      return h("div", { class: "oaw-field" }, h("label", { for: id }, f.label, f.required ? " *" : ""), control);
    });
    const form = h(
      "form",
      {
        class: "oaw-form",
        onsubmit: (e) => {
          e.preventDefault();
          const values = inputs.map(([f, c]) => [f.id, c.value.trim()]).filter(([, v]) => v);
          form.querySelector("button").disabled = true;
          this.submit(`Please place my demo order with these checkout details — ${values.map(([k, v]) => `${k}: ${v}`).join("; ")}`);
        },
      },
      h("p", { class: "oaw-form-note" }, "📝 Information needed — this form does NOT place an order. You will review the order before anything happens."),
      h("strong", {}, w.title),
      w.purpose ? h("p", { class: "oaw-small" }, w.purpose) : null,
      fieldEls,
      h("button", { type: "submit", class: "oaw-btn oaw-btn-primary" }, "Send details"),
    );
    return form;
  }

  clearChat() {
    this.stopVoiceInput(true);
    this.runtime.clearConversation();
    this.log.replaceChildren();
    this.say("assistant", h("p", {}, "Conversation cleared. Partner-site approvals were also forgotten."));
  }

  async runSelfTest() {
    this.selfTestOut.replaceChildren(h("li", {}, "Running…"));
    const res = await runSelfTest();
    this.selfTestOut.replaceChildren(
      h("li", { class: res.passed === res.total ? "oaw-pass" : "oaw-fail" }, h("strong", {}, `${res.passed}/${res.total} checks passed`)),
      ...res.results.map((r) => h("li", { class: r.passed ? "oaw-pass" : "oaw-fail" }, `${r.passed ? "PASS" : "FAIL"} — ${r.title} [${r.requirement}]`, h("div", { class: "oaw-small" }, r.detail ?? ""))),
    );
  }

  async copyDiagnostics() {
    const text = JSON.stringify(this.runtime.diagnostics(), null, 2);
    try {
      await navigator.clipboard.writeText(text);
      this.status.textContent = "Diagnostics copied (secrets are redacted).";
    } catch {
      this.status.textContent = "Clipboard unavailable — diagnostics printed to the browser console.";
      console.info(text);
    }
  }

  // ---------------------------------------------------------------- settings (BYOK)
  openSettings() {
    const s = loadSettings();
    const status = h("p", { class: "oaw-small", role: "status", "aria-live": "polite" });
    const provider = h("select", { id: "oaw-s-provider" }, Object.entries(PROVIDER_PRESETS).map(([id, p]) => h("option", { value: id, selected: id === s.provider || undefined }, p.label)));
    const baseUrl = h("input", { id: "oaw-s-base", type: "url", value: s.baseUrl || PROVIDER_PRESETS[s.provider]?.baseUrl || "", autocomplete: "off", spellcheck: "false" });
    const datalist = h("datalist", { id: "oaw-s-models" });
    const model = h("input", { id: "oaw-s-model", type: "text", list: "oaw-s-models", value: s.model || PROVIDER_PRESETS[s.provider]?.defaultModel || "", autocomplete: "off", spellcheck: "false" });
    const key = h("input", { id: "oaw-s-key", type: "password", value: s.apiKey || "", autocomplete: "off", spellcheck: "false" });
    const persistSession = h("input", { type: "radio", name: "oaw-persist", id: "oaw-p-session", value: "session", checked: s.persist !== "local" || undefined });
    const persistLocal = h("input", { type: "radio", name: "oaw-persist", id: "oaw-p-local", value: "local", checked: s.persist === "local" || undefined });
    const keyRow = h("div", { class: "oaw-field" }, h("label", { for: "oaw-s-key" }, "API key"), key, h("p", { class: "oaw-small", id: "oaw-key-hint" }));
    const sync = (resetValues) => {
      const preset = PROVIDER_PRESETS[provider.value];
      datalist.replaceChildren(...preset.models.map((m) => h("option", { value: m })));
      if (resetValues) {
        baseUrl.value = preset.baseUrl;
        model.value = preset.defaultModel;
      }
      const isDemo = provider.value === "demo";
      baseUrl.disabled = isDemo || provider.value !== "custom";
      model.disabled = isDemo;
      keyRow.hidden = isDemo;
      keyRow.querySelector("#oaw-key-hint").textContent = preset.keyHint ?? "Optional for local gateways.";
    };
    provider.addEventListener("change", () => sync(true));
    const config = () => ({ provider: provider.value, baseUrl: baseUrl.value.trim(), model: model.value.trim(), apiKey: key.value.trim(), persist: persistLocal.checked ? "local" : "session" });

    const close = () => {
      dialog.close();
      dialog.remove();
      this.chip.focus();
    };
    const dialog = h(
      "dialog",
      { class: "oaw-dialog oaw-settings", "aria-labelledby": "oaw-s-title" },
      h("h2", { id: "oaw-s-title" }, "AI model settings (bring your own key)"),
      h("p", { class: "oaw-small" }, `Recommended for low cost and reliable tool use: ${RECOMMENDED.provider === "openai" ? "OpenAI" : RECOMMENDED.provider} · ${RECOMMENDED.model}. You pay your provider directly; this website pays for nothing and never sees your key.`),
      h("div", { class: "oaw-field" }, h("label", { for: "oaw-s-provider" }, "Provider"), provider),
      h("div", { class: "oaw-field" }, h("label", { for: "oaw-s-base" }, "Provider URL (OpenAI-compatible)"), baseUrl),
      h("div", { class: "oaw-field" }, h("label", { for: "oaw-s-model" }, "Model"), model, datalist),
      keyRow,
      h(
        "fieldset",
        { class: "oaw-fieldset" },
        h("legend", {}, "Where to keep these settings"),
        h("label", { class: "oaw-check", for: "oaw-p-session" }, persistSession, " This tab only (cleared when you close it) — recommended"),
        h("label", { class: "oaw-check", for: "oaw-p-local" }, persistLocal, " Remember on this device (until you press Forget)"),
      ),
      h("p", { class: "oaw-small" }, "What is sent: your messages plus the website data needed to answer (menu, cart) go to the provider above. Your key is attached only to requests to that provider URL."),
      status,
      h(
        "div",
        { class: "oaw-actions" },
        h(
          "button",
          {
            type: "button",
            class: "oaw-btn",
            onclick: () => {
              clearSettings();
              this.runtime.setProvider({ provider: "demo" });
              this.clearChat();
              close();
            },
          },
          "Forget key & clear chat",
        ),
        h(
          "button",
          {
            type: "button",
            class: "oaw-btn",
            onclick: async () => {
              status.textContent = "Testing…";
              try {
                const r = await ProviderFactory.createBase(config()).testConnection();
                status.textContent = `${r.ok ? "✓" : "✗"} ${r.message}`;
              } catch (err) {
                status.textContent = `✗ ${err.message}`;
              }
            },
          },
          "Test connection",
        ),
        h("button", { type: "button", class: "oaw-btn", onclick: close }, "Cancel"),
        h(
          "button",
          {
            type: "button",
            class: "oaw-btn oaw-btn-primary",
            onclick: () => {
              const cfg = config();
              try {
                this.runtime.setProvider(cfg);
                saveSettings(cfg);
                close();
              } catch (err) {
                status.textContent = `✗ ${err.message}`;
              }
            },
          },
          "Save",
        ),
      ),
    );
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      close();
    });
    document.body.append(dialog);
    sync(false);
    dialog.showModal();
    provider.focus();
  }
}

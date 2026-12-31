// Runtime-owned review dialogs. The MODEL never confirms anything: these
// dialogs are the only way a site write or cross-site contact can be approved
// (FR-CON-001..003, FR-PEER-005, spec §3.1/§5 "User-owned writes").
// Both are native <dialog> elements: keyboard operable, Esc = reject, focus
// starts on the safe choice (NFR-ACC-001/003).
import { h, money } from "./dom.js";

function openDialog(dialog, safeButton) {
  document.body.append(dialog);
  dialog.showModal();
  safeButton.focus();
}

/** @returns {Promise<boolean>} true only if the visitor clicked Approve. */
export function confirmDialog(review) {
  return new Promise((resolve) => {
    const d = review.details ?? {};
    const finish = (ok) => {
      dialog.close();
      dialog.remove();
      resolve(ok);
    };
    const cartChanges = Array.isArray(d.changes) ? d.changes : [];
    const orderLines = Array.isArray(d.lines) ? d.lines : [];
    const changeRows = cartChanges.map((c) => h(
      "tr",
      {},
      h("td", {}, c.name),
      h("td", { class: "num" }, String(c.before_quantity)),
      h("td", { class: "num" }, `${c.change_quantity > 0 ? "+" : ""}${c.change_quantity}`),
      h("td", { class: "num" }, String(c.after_quantity)),
      h("td", { class: "num" }, money(c.line_total)),
    ));
    const orderRows = orderLines.map((l) => h("tr", {}, h("td", {}, l.name), h("td", { class: "num" }, String(l.quantity)), h("td", { class: "num" }, money(l.line_total))));
    const reject = h("button", { type: "button", class: "oaw-btn", onclick: () => finish(false) }, "Reject");
    const approve = h("button", { type: "button", class: "oaw-btn oaw-btn-primary", onclick: () => finish(true) }, d.approve_label ?? (cartChanges.length ? "Approve cart change" : orderLines.length ? "Approve demo order" : "Approve action"));
    const rows = cartChanges.length ? changeRows : orderRows;
    const fallbackArgs = !cartChanges.length && !orderLines.length && review.args !== undefined
      ? h("div", {}, h("h3", {}, "Action arguments"), h("pre", { class: "oaw-review-args" }, JSON.stringify(review.args, null, 2)))
      : null;
    const notice = d.notice ?? d.demo_notice ?? "Review the action details before approving.";
    const dialog = h(
      "dialog",
      { class: "oaw-dialog", "aria-labelledby": "oaw-confirm-title", "aria-describedby": "oaw-confirm-notice" },
      h("h2", { id: "oaw-confirm-title" }, "⚠ Review before it runs: ", d.title ?? d.summary ?? review.action),
      h("p", { id: "oaw-confirm-notice", class: "oaw-demo-notice" }, notice),
      rows.length
        ? h(
            "div",
            { class: "oaw-table-scroll" },
            h(
              "table",
              { class: "oaw-table" },
              h("caption", {}, cartChanges.length ? "Proposed cart changes" : "Items in this order"),
              cartChanges.length
                ? h("thead", {}, h("tr", {},
                    h("th", { scope: "col" }, "Item"),
                    h("th", { scope: "col", class: "num" }, "Current"),
                    h("th", { scope: "col", class: "num" }, "Change"),
                    h("th", { scope: "col", class: "num" }, "After"),
                    h("th", { scope: "col", class: "num" }, "Line total"),
                  ))
                : h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Item"), h("th", { scope: "col", class: "num" }, "Qty"), h("th", { scope: "col", class: "num" }, "Line total"))),
              h("tbody", {}, rows),
            ),
          )
        : null,
      fallbackArgs,
      h(
        "dl",
        { class: "oaw-dl" },
        d.subtotal !== undefined ? [h("dt", {}, "Subtotal"), h("dd", {}, money(d.subtotal))] : null,
        d.delivery_fee !== undefined ? [h("dt", {}, "Delivery fee"), h("dd", {}, money(d.delivery_fee))] : null,
        d.total !== undefined ? [h("dt", {}, "Total (not charged)"), h("dd", { class: "oaw-total" }, money(d.total))] : null,
        d.customer_name ? [h("dt", {}, "Name"), h("dd", {}, d.customer_name)] : null,
        d.fulfillment ? [h("dt", {}, "Fulfillment"), h("dd", {}, d.fulfillment)] : null,
        d.address ? [h("dt", {}, "Address"), h("dd", {}, d.address)] : null,
        d.ready ? [h("dt", {}, "Ready"), h("dd", {}, d.ready)] : null,
        [h("dt", {}, "Affected site"), h("dd", {}, review.destination ?? "This website")],
        [h("dt", {}, "Action"), h("dd", {}, h("code", {}, review.action))],
        review.id ? [h("dt", {}, "Proposal"), h("dd", {}, h("code", {}, review.id))] : null,
      ),
      h("p", { class: "oaw-small" }, "This approval applies only to the proposal shown here. If the page changes while you review it, nothing will run and you will be asked to review again."),
      h("div", { class: "oaw-actions" }, reject, approve),
    );
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      finish(false);
    });
    openDialog(dialog, reject);
  });
}

/** @returns {Promise<{approved: boolean, remember: boolean}>} */
export function consentDialog(c) {
  return new Promise((resolve) => {
    const remember = h("input", { type: "checkbox", id: "oaw-consent-remember" });
    const finish = (approved) => {
      dialog.close();
      dialog.remove();
      resolve({ approved, remember: approved && remember.checked });
    };
    const deny = h("button", { type: "button", class: "oaw-btn", onclick: () => finish(false) }, "Don't share");
    const allow = h("button", { type: "button", class: "oaw-btn oaw-btn-primary", onclick: () => finish(true) }, "Allow");
    const dialog = h(
      "dialog",
      { class: "oaw-dialog", "aria-labelledby": "oaw-consent-title" },
      h("h2", { id: "oaw-consent-title" }, "🌐 Contact another website?"),
      h(
        "dl",
        { class: "oaw-dl" },
        h("dt", {}, "Website"),
        h("dd", {}, h("strong", {}, c.origin)),
        h("dt", {}, "Partner"),
        h("dd", {}, c.target),
        h("dt", {}, "Purpose"),
        h("dd", {}, c.purpose),
        h("dt", {}, "What is shared"),
        h("dd", {}, c.shared),
      ),
      h("p", { class: "oaw-small" }, "Request text that will be used:"),
      h("blockquote", { class: "oaw-quote" }, c.request),
      h("p", { class: "oaw-small" }, "The partner's agents run here, in your browser, with your own AI provider. Your API key is never sent to the partner. Partner answers are information only."),
      h("label", { class: "oaw-check", for: "oaw-consent-remember" }, remember, " Remember my choice for this website until I close the tab"),
      h("div", { class: "oaw-actions" }, deny, allow),
    );
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      finish(false);
    });
    openDialog(dialog, deny);
  });
}

# Security and Data-Sharing Note

Deliverable 12 of the requirements document. Covers NFR-SEC-001..010, NFR-PRI-001..005 and FR-ADM-003.

## 1. What data goes where

| Data | Stays in browser | Sent to visitor's LLM provider | Sent to peer site | Stored |
|---|---|---|---|---|
| Visitor messages | ✓ | ✓ (needed to answer) | Only the short delegated request text, after consent | In memory for the tab (8 turns) |
| Website data (menu, cart, shop facts) | Rendered in browser | Only the scope an agent reads | ✗ | Menu/shop are static; cart is server memory for the anonymous session |
| Name / address typed for a demo order | Entered in browser | Sent to visitor's LLM only if the visitor uses the order assistant | ✗ | Server memory for the anonymous session; excluded from audit log |
| API key | ✓ | ✓ as `Authorization` header to the selected base URL only | **Never** | sessionStorage (default) or localStorage (opt-in) |
| Private context (`sly_data`) | ✓ | ✗ | Only fields explicitly allowed by `allow.to_downstream.sly_data` (none in this network) | Per request |
| Runtime trace / diagnostics | ✓ | ✗ | ✗ | In memory, redacted |
| Accepted action audit metadata | ✗ | ✗ | ✗ | Server-side JSONL, local persistent volume, 90-day retention; no prompts, keys, customer data or item arguments |

The panel discloses the active provider, model and destination origin at all times (NFR-USA-003, NFR-PRI-001).

## 2. Credential handling (spec §4, NFR-SEC-002)

- The key is held in a private class field of `OpenAICompatibleProvider` and attached only to
  `POST <baseUrl>/chat/completions` and `GET <baseUrl>/models`. `describe()` never returns it.
- Base URLs must be HTTPS (plain HTTP only for loopback), must not contain credentials or a query string.
- Requests use `credentials: "omit"` and `referrerPolicy: "no-referrer"`.
- Public artifacts and peer manifests are fetched without credentials; the peer manifest's `llm_router` is ignored.
- **Storage:** default *This tab only* → `sessionStorage` (cleared when the tab closes). Opt-in *Remember on this
  device* → `localStorage`. **Settings → Forget key & clear chat** removes both and clears history and consent.
- Redaction (`core/redact.js`) removes `sk-…`, `sk-or-…`, `otk_…`, Bearer tokens, AWS/GitHub/Slack/Google key shapes
  and any secret-named field from the trace, diagnostics, error messages and model output. Keys pasted into the chat
  are redacted before reaching the model.
- **Threat boundary:** like any browser BYOK design, other JavaScript on the same origin could read the key. This site
  loads no third-party scripts, and the CSP forbids them.

## 3. Content Security Policy and headers (NFR-SEC-010)

Set by `server.mjs` (copy to your production host):

```
default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:;
connect-src 'self' https://api.openai.com https://openrouter.ai https://api.otari.ai https://eu.api.otari.ai
            http://127.0.0.1:8081 http://127.0.0.1:4000 http://localhost:4000;
object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'
X-Content-Type-Options: nosniff · Referrer-Policy: no-referrer · X-Frame-Options: DENY
Cross-Origin-Opener-Policy: same-origin · Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()
```

`connect-src` is the network allow-list: the browser itself blocks requests to any other host, a second line of
defence behind the peer policy. Add custom gateways with `EXTRA_CONNECT_SRC="https://gw.example.com" npm start`.
CORS (`Access-Control-Allow-Origin: *`, GET only, no credentials) is enabled **only** for public agent artifacts.

## 4. Action safety (NFR-SEC-003..005)

- Least privilege: agents see 4 actions; only the order assistant can write; the menu expert can only read.
- Every argument is schema-validated; ids are enums; quantities bounded; business rules re-checked in `BakeryService`.
- `add_to_cart` and `update_cart` are `write` actions: each gets a runtime-owned review dialog showing the item, current
  quantity, requested change, resulting quantity, line total, and affected site. Approval is bound to one immutable
  proposal; if the page state changes while the dialog is open, the action is refused as stale.
- `place_demo_order` is `irreversible`: runtime-owned review dialog, exact-argument binding, stale-state check before
  and after approval, idempotency ledger, receipt with request id. The model cannot approve.
- Administrators can disable any tool or partner origin at runtime (Activity → Administration).

All page and assistant writes go through the same-origin Node API. The server validates action names and schemas,
rechecks business rules and state versions, and stores accepted action metadata before returning success. Assistant
proposals are bound to short-lived, single-use server proposal IDs and frozen arguments. A failed audit write causes
an accepted in-memory mutation to be rolled back and returns an error. The browser cannot submit arbitrary audit
entries; there is no public audit-read endpoint.

The persistent log lives at `data/audit/audit.jsonl` by default (override with `AUDIT_LOG_DIR`). A server-generated
HMAC reference groups events from the same short-lived session without storing the cookie value. Retention defaults
to 90 days (`AUDIT_RETENTION_DAYS`); old records are pruned at startup and every six hours. See
[AUDIT_LOG.md](AUDIT_LOG.md) for the event fields and operational limits.

## 5. Peer safety (NFR-SEC-006/007)

Closed policy with an explicit `allowed_peers` list · refusal **before** any network contact · consent dialog naming
origin, partner, purpose and the exact request text · session-scoped "remember" per origin · cycle detection · shared
budget · peer instructions treated as untrusted data · peer site actions unavailable · provenance on every answer.

## 6. Threat model summary

| Threat | Mitigation |
|---|---|
| Prompt injection via chat or peer text | Runtime rules first; tool results marked as data; hard guards make actions safe regardless; output verification |
| Model invents prices / order numbers | Output validator + repair + sanitize |
| Model calls a tool that doesn't exist / a private function | Registry guard; only manifest-listed actions are exposed |
| Model sends malformed or out-of-range arguments | Schema guard; nothing executes |
| Unapproved site write or consequential action | Confirmation guard; proposal state machine forbids execution without approval |
| Cart changes while reviewing | Stale-state guard (twice) |
| Double submission | Idempotency guard; version bump after order |
| Key exfiltration to peer / logs | Key isolation, redaction, CSP, tests prove absence |
| Malicious peer manifest changes router | Ignored and traced |
| Infinite agent loops / cost blow-up | Budgets, timeouts, per-message cost cap |
| Path traversal on static paths | Normalised path check; static paths remain GET/HEAD only |
| Forged client audit events | No client audit endpoint; server records only after validating and executing actions |
| XSS via model output | All model text rendered as text nodes, never `innerHTML` |

## 7. Not supported in this MVP (by design)

Real payments · durable orders/accounts · inventory sync · delivery tracking · emails/SMS · cross-site actions ·
authenticated MCP · public MCP facade · visitor identity verification · multi-instance coordination. The demo now
has a small same-origin backend for session cart/order state and metadata audit, but it is not a production transaction
service. Its local JSONL log is access-controlled by filesystem permissions but is not cryptographically tamper-proof
or backed by an immutable log service. The anonymous session reference does not identify a person, and the browser's
confirmation UI is not cryptographic proof that a human approved an action. See [DEPLOYMENT.md](DEPLOYMENT.md).

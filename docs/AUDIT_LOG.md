# Persistent action audit log

The hackathon Node host records server-accepted bakery writes to a local JSON Lines file. The server creates an event
only after validating the action, checking the current state version, executing the business rule and saving the audit
record. If the audit write fails, the in-memory state change is rolled back and the API reports failure.

## What is recorded

Each line contains only:

- schema version, random event ID and UTC timestamp
- an HMAC reference for the anonymous browser session (the session cookie itself is not stored)
- action channel (`assistant_proposal`, `site_control` or `checkout_form`)
- action name and effect (`write` or `irreversible`)
- accepted/refused outcome, state version, duration, and an optional short reason code

The allow-listed actions are `add_to_cart`, `update_cart` and `place_demo_order`. The log excludes prompts, tool
arguments, item names/quantities, customer names, addresses, order IDs, API keys, cookies and provider responses.
Refusals caused by invalid request schemas or expired proposal IDs are rejected before execution and are not logged;
state conflicts and business-rule refusals are logged with a generic reason code.

This log proves that this server accepted or refused a specific action under an anonymous session reference. It does
not establish who the person was, prove a human approved the browser confirmation, or retain enough data to recreate
the exact order/cart contents.

## Location and retention

Default path: `data/audit/audit.jsonl` relative to the project root. Set `AUDIT_LOG_DIR` to move it to a private,
persistent directory outside `site/` and `peer/`. A separate `.session-hmac-key` in that directory protects session
references from straightforward correlation with raw cookies. Protect and back up the directory as sensitive
operational data. If the key is lost, older session references remain readable but cannot be correlated with new
ones.

Retention defaults to 90 days and is configurable with `AUDIT_RETENTION_DAYS` (bounded to 1–365). Expired lines are
removed at server startup and every six hours. Keep backups under the same deletion policy. The file is append-only
during normal operation and written with restrictive file permissions where supported, but it is not tamper-evident,
encrypted, replicated, or an immutable compliance log.

## Operator access

There is no browser/API endpoint for reading audit records. On the host, run:

```powershell
npm run audit:show
```

The command prints the safe metadata fields only. To use a non-default path, set `AUDIT_LOG_DIR` in the same shell.
Do not place the log under a web root or include it in public bug reports.

## Scope and limitations

This MVP runs one Node process. Cart/order state is held in memory and disappears when the server restarts or the
anonymous session expires; only the audit metadata persists. Do not run multiple app replicas against one JSONL file.
For a public service, move accepted writes and audit insertion into a transactional database, add operator/user
identity and authorization as needed, use coordinated retention and backups, and consider a tamper-evident central
logging service.

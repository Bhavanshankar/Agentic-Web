# Test Report

> The results below are the previous baseline. The new same-origin bakery API, server-owned cart writes and persistent
> audit log have not been run through the automated suite in this work session.

Deliverables 13 and 14: configuration, browser, action and peer test results, and evidence of validation against the
Worldwide Agentic Web MVP profile 0.3.

**Environment:** Windows 11 Enterprise, Node.js v25.9.0, Chromium-based browser pane, run date 2026-12-01.
Re-run everything with `npm run check`.

## 1. Summary

| Suite | Command | Result |
|---|---|---|
| Configuration validation (§17.1) | `npm run validate` | **29 / 29 checks passed** → `reports/validation-report.json` |
| Automated tests (unit, integration, security, server) | `npm test` | **44 / 44 passed** |
| Conformance self-test (spec §6) — Node | inside `npm test` | **13 / 13 passed** |
| Conformance self-test — in the browser | Activity → Run conformance self-test | **13 / 13 passed** |
| Eval / drift harness — demo model | `npm run eval:mock` | **45 / 45 runs (100%)**, tool-path consistency 100%, no drift vs baseline |
| Eval / drift harness — OpenAI gpt-4o-mini | `npm run eval:openai` | **Not yet run** — needs your `OPENAI_API_KEY`; see §6 |

## 2. Configuration validation (doc §17.1)

Valid JSON · required manifest fields · required network fields · unique agent names · front agents resolve · local
tool references resolve · every manifest `agentTools` entry is registered by `site-actions.js` · every action schema is
valid JSON Schema · effects classified and consistent with the manifest · consequential action has a review preview ·
peer origins permitted by policy · at least two agents per network · no credentials, local paths or env substitutions
in any of the 53 + 5 public files. The validator caught one real issue during development (a key-shaped test literal
in `self-test.js`), which was fixed by building the value at runtime.

## 3. Automated tests (doc §17.2, §17.3)

| Area | Tests |
|---|---|
| Schema & network | JSON Schema keywords; schema definitions; rejection of each defect class (duplicate names, missing description/parameters/instructions/tools, unresolved `{x}` and `${ENV}`, local paths, secrets, unknown refs, self-reference, executable keys, bad peer URL, front agent, undeclared action); manifest rules; Composite builder; peer URL parsing; build output equals the published file |
| Harness | limit clamping; budgets (depth, calls, cost, time); output grounding (amounts, IDs, claims, negation, empty, secrets); input guard; redaction; confirmation State machine; peer policy & consent registry; Retry / Caching / Timeout / CostMeter decorators; Singleton; Command unknown-outcome semantics; action registry safety |
| Website & runtime | Memento rollback; bakery rules incl. stale version; scoped grounding adapter; AC-001, AC-002/003, AC-004, AC-006 + AC-012, FR-CON-004, FR-UI-004, AC-007, AC-008 (key only to the router, never in diagnostics), AC-010/011 (real peer bundle), FR-PEER-007, FR-ADM-005 |
| Provider & server | deterministic request body; reasoning-model handling; HTTPS-only base URL; HTTP error mapping without key leakage; tool-call adaptation; factory decoration; dev server CSP, nosniff, CORS only on public artifacts, traversal blocked, POST refused |

## 4. Conformance self-test (spec §6)

| Check | Result |
|---|---|
| Invalid network rejected before any model call | PASS — `NETWORK_INVALID` duplicate name, 0 model requests |
| Schema-invalid action arguments rejected, state unchanged | PASS |
| Unregistered tool cannot be called | PASS |
| Consequential action needs confirmation; reject leaves state unchanged | PASS |
| State change between review and execution detected | PASS — `stale`, 0 commits |
| Approved action runs once; identical repeat not executed | PASS — 1 commit, duplicate flagged |
| Peer origin outside allow-list refused before contact | PASS — 0 requests to the denied origin |
| Declining consent sends nothing to the peer | PASS |
| Peer runs locally; never receives key; router not replaced; no private context | PASS — 3 peer fetches, no `Authorization`, attacker router unused, 0 sly fields |
| Composition cycle stopped | PASS |
| Over-budget request stopped visibly | PASS |
| Invented price never shown | PASS — replaced by `[unverified]` + notice |
| Missing provider key stops with a setup error | PASS |

## 5. Browser verification (manual, http://127.0.0.1:8080 + :8081)

| Step | Observed |
|---|---|
| Page load | Menu, cart and visit sections render; no console errors; launcher enables after load (page usable first) |
| "Add two butter croissants and a flat white" | Two cart actions with receipts; the page's cart updated (2 × Butter Croissant, 1 × Flat White, $11.50) |
| "Place my order for pickup, my name is Sam Lee" | Review dialog: items, quantities, subtotal, delivery fee, total "(not charged)", name, pickup, ready time, destination origin, demo notice; focus on **Reject** |
| Approve | Answer with DEMO order id and total, ✅ receipt card, page receipt shown, cart emptied |
| "Any events in Riverbend this weekend?" | Consent dialog naming `http://127.0.0.1:8081`, partner, purpose, what is shared, exact request text; **Allow** → real cross-origin `GET agent-manifest.json` 200 and `riverbend_events.network.json` 200; answer with provenance line |
| Activity panel | Live trace of agents, model calls, tools, receipts, consent, durations; cost meter |
| Settings | Demo: key field hidden; OpenAI: base URL `https://api.openai.com/v1`, model `gpt-4o-mini`, key field shown; session-only storage default |
| OpenAI reachability | `GET https://api.openai.com/v1/models` from the page origin under the CSP → HTTP 401 without a key (CORS and CSP allow the call) |

Defects found and fixed during browser testing: (1) CSS `display:grid` overrode the `hidden` attribute, showing the
API-key field in demo mode and the delivery-address field for pickup — fixed with `[hidden]{display:none!important}`;
(2) the peer's optional `links.json` returned 404 (console noise) — published an empty map.

## 6. Still to do with your OpenAI key

```powershell
$env:OPENAI_API_KEY = "<your key>"
node eval/run-eval.mjs --provider openai --model gpt-4o-mini --repeat 3 --update-baseline
```

Then copy the pass rate, consistency and timings from `reports/eval-openai-gpt-4o-mini.md` into this section and
into the compatibility record in [PROVIDERS.md](PROVIDERS.md). Treat any case below 100% as a prompt/tool-description
fix to make before a client demo.

Not covered: formal WCAG audit (keyboard + ARIA implemented, not audited), live OpenRouter/Otari runs, live MCP server,
production HTTPS deployment.


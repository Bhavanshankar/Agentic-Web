# Requirements Traceability

Status: ✅ implemented and tested · 🟡 implemented, verified manually / partially · ⛔ out of MVP scope (documented).
Test references: `T:` = `tests/*.test.mjs` test name, `S:` = self-test id, `E:` = eval case id, `V:` = `npm run validate`.

## 9.1 Network publication
| ID | Implementation | Evidence | |
|---|---|---|---|
| FR-NET-001 | `site/lumen_lane_bakery.network.json` | V | ✅ |
| FR-NET-002 | Data-only; executable keys (`class`, `include`, `code`…) rejected — `definition-validator.js` | T: rejects each class of defect | ✅ |
| FR-NET-003 | `metadata.description` required | T, V | ✅ |
| FR-NET-004/005/006/007/008/009 | Top-level `tools`; unique names; `function.description`; `function.parameters` schema; `instructions`; `tools` list | T: rejects each class of defect; V | ✅ |
| FR-NET-010/011 | `build/build-networks.mjs` resolves `{placeholders}`; validator rejects unresolved, `${ENV}`, local paths | T: build step…; V | ✅ |
| FR-NET-012 | Secret scan of all public files | V; T | ✅ |

## 9.2 Manifest
| ID | Implementation | Evidence | |
|---|---|---|---|
| FR-MAN-001..004 | `site/agent-manifest.json` (`networks[].name/front_man/hocon`) | T: AC-001; V | ✅ |
| FR-MAN-005 | `actions.module`, `actions.agentTools`, `actions.effects` | V: every agentTools entry registered | ✅ |
| FR-MAN-006 | `peer_policy.mode: closed`, `allowed_peers` | V; S: denied-origin | ✅ |
| FR-MAN-007 | `profile`, `version` | V (warns if missing) | ✅ |

## 9.3 Browser runtime
| ID | Implementation | Evidence | |
|---|---|---|---|
| FR-RUN-001/002 | ES-module runtime in `site/runtime`, loads over HTTP(S) | Browser check (TEST_REPORT §5) | ✅ |
| FR-RUN-003 | `AgenticRuntime.send` → `FrontAgentRun` | T: AC-001 | ✅ |
| FR-RUN-004 | `AgentTool` → `SubAgentRun` | T: AC-004 | ✅ |
| FR-RUN-005 | `SiteActionTool` via guard chain | T: AC-004 | ✅ |
| FR-RUN-006 | `ExecutionBudget`, `TimeoutDecorator`, action timeout | S: budget; T: Timeout decorator | ✅ |
| FR-RUN-007 | `toUserMessage` friendly, redacted errors | S: missing-key; T: HTTP errors map… | ✅ |
| FR-RUN-008 | Activity panel (trace observer) | Browser check | ✅ |
| FR-RUN-009/010 | Text + widgets (`render_form`) carried in `ctx.widgets` through handoffs | T: FR-UI-004 form widget | ✅ |

## 9.4 User interface
| ID | Implementation | Evidence | |
|---|---|---|---|
| FR-UI-001..003 | `ui/agent-panel.js`, bounded history | Browser check | ✅ |
| FR-UI-004 | Form widget from `render_form` | T; E: checkout-missing-details | ✅ |
| FR-UI-005 | Form labelled "does NOT place an order"; separate modal review dialog | Browser check | ✅ |
| FR-UI-006 | Receipt cards; page receipt | T: AC-004; browser | ✅ |
| FR-UI-007 | Keyboard: Enter/Shift+Enter, Esc, native `<dialog>`, focus rings, `role=log/status/alert` | Browser check | 🟡 (no formal audit) |

## 9.5 LLM configuration
| ID | Implementation | Evidence | |
|---|---|---|---|
| FR-LLM-001..004 | Settings dialog: provider, base URL, model, key | Browser check | ✅ |
| FR-LLM-005 | BYOK; manifest `llm_router.mode: byok`; default is free demo | T: AC-008 | ✅ |
| FR-LLM-006 / FR-PEER-006 | Peer runs on `executor.getProvider()` of the caller | S: peer-boundary | ✅ |
| FR-LLM-007 | Disclosure bar names provider + origin | Browser check | ✅ |
| FR-LLM-008 | `CORS` error code, Test connection | T: HTTP errors map… | ✅ |
| FR-LLM-009 | OpenRouter, Otari, custom presets | `provider-factory.js` | 🟡 (not live-tested here) |

## 9.6 Grounding
| ID | Implementation | Evidence | |
|---|---|---|---|
| FR-GRD-001/003 | `website_get_bakery_info` reads the same `BakeryService` as the page | T: AC-002/003; E: menu-vegan, price-lookup | ✅ |
| FR-GRD-002/005 | Instructions + `OutputValidator` money/ID/claim rules | S: grounding; E: not-on-menu, sold-out | ✅ |
| FR-GRD-004 | `scope`/`dietary`/`category` filters; sub-agents get only the request | T: grounding adapter returns only scope | ✅ |
| FR-GRD-006 | `version` + `as_of` in every state read | T | ✅ |

## 9.7 Actions
| ID | Implementation | Evidence | |
|---|---|---|---|
| FR-ACT-001 | `ActionRegistry` + `RegistryGuard`; only manifest `agentTools` exposed | S: unregistered-tool; T: ActionRegistry refuses… | ✅ |
| FR-ACT-002/003/004 | `inputSchema` + `SchemaGuard` before execute | S: schema-reject | ✅ |
| FR-ACT-005 | `ActionCommand` receipts | T: ActionCommand… | ✅ |
| FR-ACT-006 | `StateStore` observer → page re-render | T: AC-004; browser | ✅ |
| FR-ACT-007 | Actions wrap `BakeryService` (same as page buttons) | Code review | ✅ |
| FR-ACT-008 | `effect: read / write / irreversible` | V | ✅ |
| FR-ACT-009 | `ConfirmationGuard` | S: confirm-reject | ✅ |
| FR-ACT-010 | `IdempotencyGuard` | S: idempotency | ✅ |

## 9.8 Confirmation & consistency
| ID | Implementation | Evidence | |
|---|---|---|---|
| FR-CON-001/002/003 | `ui/dialogs.js confirmDialog` with items, qty, totals, fulfillment, destination | T: AC-006; browser | ✅ |
| FR-CON-004 | Reject → `cancelled`, no change | T: FR-CON-004 | ✅ |
| FR-CON-005/006 | `StaleStateGuard` before and after approval + service-level version check | S: stale-state; T: AC-007 | ✅ |
| FR-CON-007 | `ActionProposal` State machine, frozen args per proposal | T: confirmation State machine | ✅ |

## 9.9 Peers
| ID | Implementation | Evidence | |
|---|---|---|---|
| FR-PEER-001/002 | URL tool refs; `parseNetworkUrl` | T: peer URL parsing | ✅ |
| FR-PEER-003/004 | `PeerPolicy` + `PeerPolicyGuard` before fetch | S: denied-origin | ✅ |
| FR-PEER-005 | `ConsentGuard` + consent dialog | S: consent-decline; E: peer-consent-denied | ✅ |
| FR-PEER-007 | Peer `website_*` → `UnavailableTool` | T: peer's own site action is unavailable | ✅ |
| FR-PEER-008 | `informational_only` + note + UI provenance line | T: AC-010/011 | ✅ |
| FR-PEER-009 | `provenance {network, origin, url, hash}` | T: AC-010/011 | ✅ |

## 9.10 MCP / WebMCP
| ID | Implementation | Evidence | |
|---|---|---|---|
| FR-MCP-001/002 | `{url, tools}` descriptors → `McpServerRef`/`McpTool` (distinct kind), `mcp-client.js`; WebMCP via `navigator.modelContext` | T: builder produces typed children | 🟡 (no live MCP server in demo) |
| FR-MCP-003 | `agent-mcp.json` + manifest `agent_mcp.available: false` | V | ✅ |
| FR-MCP-004 | Secret scan | V | ✅ |
| FR-MCP-005 | `GuardedToolProxy` trace: tool, outcome, duration, confirmation | Trace | ✅ |

## 9.11 Discovery & 9.12 Admin
| ID | Implementation | Evidence | |
|---|---|---|---|
| FR-DIS-001/002 | Stable URLs, `<link rel="agent-manifest">`, manifest `directory` | V | ✅ |
| FR-DIS-003 | Optional registry — documented | DEPLOYMENT.md | ⛔ optional |
| FR-DIS-004 | Registry never treated as authorization | Design | ✅ |
| FR-ADM-001 | `tools/validate.mjs` | V | ✅ |
| FR-ADM-002/003 | Error codes, redacted trace & diagnostics | T: AC-008 key never in diagnostics | ✅ |
| Audit trail (MVP ops) | `server/audit-log.js`, metadata-only JSONL, 90-day prune | Manual review; new backend path not covered by this report | 🟡 |
| FR-ADM-004 | Demo mode + in-memory demo orders (no external side effects) | E (mock) | ✅ |
| FR-ADM-005 | `setToolEnabled`, `setPeerEnabled`, Administration panel | T: admin kill-switch | ✅ |

## Non-functional highlights
NFR-INT-001..004 ✅ (MVP JSON, plain HTTP(S), provider isolation, no proprietary platform) · NFR-POR-001..003 ✅ ·
NFR-SEC-001..010 ✅ (see SECURITY_AND_DATA.md; production HTTPS is a deployment step) · NFR-PRI-001..005 ✅ ·
NFR-REL-001 ✅ (Memento rollback, T: store) · NFR-REL-002/004 ✅ · NFR-REL-003 ✅ · NFR-PER-001/002 ✅ (runtime loads
on idle after the page) · NFR-PER-003/004/005 ✅ (timeouts; "Working…" after 1 s; per-span durations) ·
NFR-ACC-001..004 🟡 (keyboard + ARIA implemented; no formal WCAG audit) · NFR-USA-001..005 ✅ (receipts vs answers,
demo badges, provider chip) · NFR-MAI-001..004 ✅.

## Spec §6 MVP interoperability checks
| Check | Evidence |
|---|---|
| Publish a two-agent network and manifest | V (3 agents + 2-agent peer) |
| Run with default router; BYOK path | Demo default; T: AC-008 (OpenAI path) |
| Internal agent + grounded site action | T: AC-002/004 |
| Load an exact named network from a second origin after approval | T: AC-010/011; browser (real CORS on :8081) |
| Second site never receives key, cannot change router | S: peer-boundary |
| Private context absent at peer unless allowed | S: peer-boundary (`sly fields at peer=[]`) |
| Stop invalid network, cycle, over-budget, denied origin visibly | S: invalid-network, cycle, budget, denied-origin |

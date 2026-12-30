# Architecture

## 1. System context

```mermaid
flowchart LR
  V([Visitor]) --> UI["Agent panel<br/>chat · review dialog · consent dialog · settings · activity"]
  UI --> RT["AgenticRuntime (Facade)"]
  RT --> NL["NetworkLoader + NetworkBuilder<br/>manifest & network validation"]
  RT --> EX["AgentExecutor<br/>Template-Method agent loop"]
  EX --> PV["LLM Provider (Strategy)<br/>Cache ▸ CostMeter ▸ Retry ▸ Timeout"]
  PV -->|visitor's key, HTTPS| LLM[("OpenAI / OpenRouter / Otari / LiteLLM")]
  EX --> TF["ToolFactory ▸ GuardedToolProxy"]
  TF --> GC["Guard chain<br/>(Chain of Responsibility)"]
  GC --> AG["Local agents<br/>(Composite children)"]
  GC --> SA["Site actions (Command)<br/>server proposal API"]
  SA --> API["Same-origin Bakery API<br/>schema + version checks"]
  API --> BS["Session BakeryService + StateStore<br/>(Node memory)"]
  BS --> AL["Metadata AuditLog<br/>JSONL · 90 days"]
  API --> PG["Page UI via remote state mirror"]
  GC --> PR["PeerRunner"]
  PR -->|CORS GET, no credentials| PEER[("Peer origin :8081<br/>agent-manifest.json + network JSON")]
  EX --> OV["Output validator<br/>grounding rules"]
  RT --> TR["Trace + EventBus (Observer)"] --> UI
```

The static diagram is in [architecture.svg](architecture.svg).

The website owns its data and operations; the visitor owns the choice of LLM and the key; the runtime coordinates and
enforces controls (requirements doc §8).

## 2. Layers and folders

| Layer | Folder | Responsibility | Depends on |
|---|---|---|---|
| Website | `site/js/` | Menu data, browser display mirror, page UI and remote same-origin client | Node API |
| Backend | `server/` | Anonymous session state, schema/version checks, server-issued proposals and audit writes | website business rules, local filesystem |
| Integration | `site/site-actions.js` | Registers the 4 agent-callable operations; assistant writes use server-issued proposals | website layer, Node API client |
| Public artifacts | `site/*.json`, `peer/*.json` | Manifest, resolved network, links, MCP declaration | — |
| Runtime core | `site/runtime/core`, `schema` | Errors, redaction, event bus, trace, JSON Schema | — |
| Network model | `site/runtime/network` | Validation, Composite model, Builder, Loader | core |
| Inference | `site/runtime/llm` | Provider strategies, decorators, factory, price catalog | core |
| Tools | `site/runtime/tools` | Action registry, Command, Abstract Factory + Proxy, MCP client | core, harness |
| Harness | `site/runtime/harness` | Guards, budget, confirmation State, peer policy, input/output validation, self-test | core |
| Engine | `site/runtime/engine` | Facade, executor (Template Method), peer runner, context, conversation | all above |
| UI | `site/runtime/ui` | Panel, dialogs, settings storage, mount | engine |

The runtime has **no DOM dependency below `ui/`**, so the identical code runs in Node for tests and the eval harness
(`tools/lib/headless.mjs`).

## 3. Agent network

```mermaid
flowchart TD
  C["bakery_concierge (front)"] --> M["menu_expert"]
  C --> O["order_assistant"]
  C --> P["riverbend_events<br/>(peer URL http://127.0.0.1:8081/riverbend_events)"]
  M --> R1["website_get_bakery_info (read)"]
  O --> R2["website_get_bakery_info (read)"]
  O --> W1["website_add_to_cart (write)"]
  O --> W2["website_update_cart (write)"]
  O --> X["website_place_demo_order (irreversible → review dialog)"]
  O --> F["render_form (collect missing details)"]
  P -.runs in caller's browser.-> E["events_guide (peer front)"] --> EC["event_calendar"]
  E -.-> U["website_register_for_event<br/>UNAVAILABLE to callers (FR-PEER-007)"]
```

## 4. Request lifecycle

```mermaid
sequenceDiagram
  autonumber
  actor V as Visitor
  participant UI as Agent panel
  participant RT as Runtime facade
  participant EX as Executor
  participant LLM as Visitor's LLM
  participant G as Guard chain
  participant API as Same-origin Bakery API
  participant S as Session BakeryService
  participant AL as AuditLog
  V->>UI: "Place my order for pickup, my name is Sam Lee"
  UI->>RT: send(text)
  RT->>RT: InputGuard · new ExecutionBudget · RunContext
  RT->>EX: FrontAgentRun(concierge)
  EX->>LLM: system rules + instructions + history + text + tool schemas
  LLM-->>EX: tool_call order_assistant
  EX->>G: invoke(order_assistant) → SubAgentRun
  EX->>LLM: tool_call website_get_bakery_info(scope=cart)
  G->>API: GET state → {cart, version 7}
  API->>S: agentState()
  S-->>API: {cart, version 7}
  API-->>G: scoped state
  EX->>LLM: tool_call website_place_demo_order(..., expected_version 7)
  G->>G: parse ▸ registry ▸ budget ▸ schema ▸ idempotency ▸ stale(7=7)
  G->>UI: confirm(review: items, totals, name, destination)
  V->>UI: Approve
  G->>G: stale check again (FR-CON-005)
  G->>API: commit one-use proposal ID
  API->>S: placeDemoOrder() with frozen arguments
  S-->>API: demo receipt
  API->>AL: append metadata event + fsync
  AL-->>API: saved
  API-->>UI: accepted result → page mirror re-renders
  LLM-->>EX: final text with DEMO-XXXX
  EX->>EX: OutputValidator (amounts, IDs, claims) ✔
  EX-->>RT: answer
  RT-->>UI: text + receipts + widgets + provenance
```

## 5. Trust boundaries (requirements doc §13)

| # | Boundary | Control in code |
|---|---|---|
| 1 | Visitor → website | `InputGuard` (length, control chars, secret redaction, injection flags); runtime rules placed first in every prompt |
| 2 | Website → LLM provider | Key held privately in `OpenAICompatibleProvider`; HTTPS-only base URL; minimal scoped context; `credentials: "omit"`; CSP `connect-src` allow-list |
| 3 | LLM output → website action | `ArgumentParseGuard`, `RegistryGuard`, `SchemaGuard`, `ConfirmationGuard`, `StaleStateGuard`, `IdempotencyGuard`; business rules re-checked in `BakeryService` |
| 4 | Local network → peer network | `PeerPolicyGuard` (before any fetch), `CycleGuard`, `ConsentGuard`, sly_data deny-by-default, peer router ignored, peer site actions unavailable |
| 5 | Public configuration → runtime | `validateManifest`, `validateNetworkDefinition`, size limits, exact-name resolution, redirect-origin check |
| 6 | Browser → bakery backend | Same-origin HttpOnly session cookie, Origin check, strict schemas, version checks and server action allow-list; anonymous identity only |
| 7 | Bakery backend → audit storage | Metadata allow-list, HMAC session reference, 90-day pruning, audit write required before success; local file is not tamper-proof |

## 6. Execution limits

Defaults (`harness/budget.js`), overridable by the manifest `limits` block and clamped to hard maxima:
depth 4 · 12 agent invocations · 24 model calls · 30 tool calls · 2 remote calls (manifest) · 6 steps per agent ·
120 s · $0.05 per visitor message · 8 history turns. Each model call also has a 45 s timeout; site actions 10 s.

## 7. Outcome semantics

Tool results returned to the model always use one envelope: `succeeded` (ran; `result.ok:false` = site refused),
`error` (nothing ran), `cancelled` (visitor declined), `stale` (page changed; nothing ran), `unknown` (a write timed out
— may or may not have happened; **never retried**). These mirror spec §3.1 "Report outcomes accurately".

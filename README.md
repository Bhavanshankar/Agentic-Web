# Open Agentic Web  — Lumen Lane Bakery

A complete, runnable **agentic website** that follows the *Worldwide Agentic Web  Specification*.
A normal bakery website publishes its AI agents as open, readable JSON; the visitor's **browser** runs them with the
visitor's **own** AI key (OpenAI by default); the agents can read the live menu and cart, propose cart changes and
**demo** orders for browser review before they run, and — with consent — borrow a second website's agents
(a community-events site on another origin).

Everything is wrapped in a **harness** (guard chains, budgets, output verification, an eval/drift harness) and is
structured with **Gang-of-Four design patterns**. No npm packages are required.

> New to agents? Start with **[docs/BEGINNERS_GUIDE.md](docs/BEGINNERS_GUIDE.md)** — written so a high-school student can follow it.

![Architecture](docs/architecture.svg)

## Quick start (2 minutes)

Requirements: **Node.js 20+** (tested on Node 25) and a modern browser. Nothing to install.

```powershell
npm start
```

Open **http://127.0.0.1:8080/** and open the assistant from the floating mascot button.

- It starts in **Demo mode** — a free, offline, scripted simulator (clearly labelled, not AI). Good for trying the flow.
- For real AI: click **⚙ Settings → Provider: OpenAI**, keep model **gpt-4o-mini** (cheapest reliable tool-caller),
  paste your OpenAI key, **Save**. The key stays in your browser tab and is sent only to `api.openai.com`.

Try: *"Which pastries are vegan?"*, *"Add two butter croissants and a flat white"*, *"Place my order for pickup, my name
is Sam Lee"*. Approve each proposed cart change or order in its review dialog. *"Any events in Riverbend this weekend?"*
opens a consent dialog before the peer site is contacted.

The peer site runs at **http://127.0.0.1:8081/** (same command).

To publish the site, use the included [Vercel configuration](vercel.json) or [Render Blueprint](render.yaml). The Vercel setup includes the API function and peer site; the Render Blueprint creates a persistent Node bakery service and a separate peer service. See [deployment instructions](docs/DEPLOYMENT.md) for setup steps and platform limits.

## Commands

| Command | What it does |
|---|---|
| `npm start` | Serves the bakery (port 8080) and the peer events site (port 8081) with CSP + CORS rules |
| `npm run audit:show` | Prints safe metadata fields from the local persistent audit log |
| `npm run build` | Resolves `agents/*.source.json` (with `{placeholders}`) into published `*.network.json` |
| `npm run validate` | Pre-deployment checks: schemas, references, peer policy, secret/local-path scan → `reports/validation-report.json` |
| `npm test` | 44 automated tests (unit, integration, security, server headers, conformance self-test) |
| `npm run eval:mock` | Drift/eval harness on the 15 golden cases with the free demo model |
| `npm run eval:openai` | Same golden cases against real OpenAI (needs `OPENAI_API_KEY` in your environment) |
| `npm run check` | build + validate + test + eval:mock — the full gate |

Running the eval against OpenAI (estimated **≈ $0.05–0.15** for 15 cases × 3 repeats with gpt-4o-mini; a typical
visitor message costs ≈ $0.001–0.003). The harness prints the estimated spend and stops at `--max-cost` (default $1):

```powershell
$env:OPENAI_API_KEY = "<your key>"; npm run eval:openai
```

Add `-- --update-baseline` once to record the tool paths as the drift baseline; later runs report any case whose
behaviour changed. Reports go to `reports/`.

## What is in the box

```
agents/                    Authoring sources (HOCON-style replacement strings)
build/build-networks.mjs   Resolves sources into published, data-only JSON
site/                      Bakery UI and public agent artifacts (served by the Node host)
  agent-manifest.json      Public index: networks, front agent, actions, peer policy, router metadata
  lumen_lane_bakery.network.json   The 3-agent network (concierge → menu expert, order assistant, peer)
  links.json, agent-mcp.json       Peer link map; honest "no public MCP facade" declaration
  site-actions.js          The 4 site actions the agents may call (read / write / irreversible)
  js/                      The normal website: data, state store, business logic, page UI
  runtime/                 The browser agent runtime (also runs in Node for tests)
    core/ schema/ network/ llm/ tools/ harness/ engine/ ui/
peer/                      Riverbend Community Events — the second origin (peer network)
tools/validate.mjs         Configuration validator      tools/lib/headless.mjs  Headless runtime for tests/eval
tests/                     node:test suites             eval/                   Golden cases + drift harness
server.mjs                 Zero-dependency Node host + same-origin bakery API
api/index.js               Vercel serverless adapter for the same bakery API
render.yaml, vercel.json   Render and Vercel deployment configuration
server/                    Anonymous session API and metadata audit writer
data/audit/                 Local persistent audit files (created at runtime; never served)
docs/                       Project and operational documentation
```

## Documentation

| Document | For |
|---|---|
| [BEGINNERS_GUIDE.md](docs/BEGINNERS_GUIDE.md) | Everyone — what agents are and how this site works, step by step |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | Developers — components, request lifecycle, trust boundaries, diagrams |
| [DESIGN_PATTERNS.md](docs/DESIGN_PATTERNS.md) | Reviewers — every GoF pattern used, where, and why |
| [HARNESS.md](docs/HARNESS.md) | Reliability — guardrails, anti-drift strategy, eval harness, the "99%" question |
| [SECURITY_AND_DATA.md](docs/SECURITY_AND_DATA.md) | Security review — credentials, storage, what is sent where, CSP, threats |
| [PROVIDERS.md](docs/PROVIDERS.md) | Ops — supported LLM providers, models, cost, CORS, compatibility record |
| [DEPLOYMENT.md](docs/DEPLOYMENT.md) | Ops — running the Node host, HTTPS proxy setup, changing peer URLs |
| [AUDIT_LOG.md](docs/AUDIT_LOG.md) | Ops — persistent metadata audit trail and its limits |
| [REQUIREMENTS_TRACEABILITY.md](docs/REQUIREMENTS_TRACEABILITY.md) | Compliance — every requirement ID → code → test |
| [TEST_REPORT.md](docs/TEST_REPORT.md) | Evidence — results of validation, tests, self-test, eval and browser checks |

## Known limits (by design for the MVP)

Cart and demo order state is held in server memory per anonymous browser session and resets when the server restarts;
there are no real payments, accounts, durable orders, inventory, delivery or emails. Accepted write metadata is
persisted locally for 90 days (see [docs/AUDIT_LOG.md](docs/AUDIT_LOG.md)).
Vercel serverless instances can reset or split that in-memory state, and their temporary audit files are not durable;
use the Render configuration for a single persistent Node process and audit disk.
There is no public server-side MCP endpoint (a static host cannot provide one — declared in `agent-mcp.json`).
Cross-site *actions* are not supported (peers give information only). LLM behaviour varies by model; use the eval
harness to qualify any model before relying on it. See [docs/SECURITY_AND_DATA.md](docs/SECURITY_AND_DATA.md) §7.

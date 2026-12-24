# Beginner's Guide — How this "agentic website" works

*Written for someone who has never worked with AI agents. No coding knowledge needed for sections 1–6.*

---

## 1. The big idea in one paragraph

Today, AI assistants live inside big companies' apps. If you want an assistant to help you order from a small bakery,
the bakery usually has to join some company's platform. The **Open Agentic Web** idea is different: the bakery puts a
small, readable "instruction file" for its assistants on its **own website**, and **your web browser** runs those
assistants using **an AI service you choose** (for example OpenAI) and **your own key**. No middle-man platform.

## 2. Words you need (glossary)

| Word | Plain meaning | In this project |
|---|---|---|
| **LLM** (large language model) | The AI "brain" that reads text and writes text, e.g. GPT-4o-mini | Called through OpenAI's API |
| **Agent** | An LLM given a job description and some tools | `menu_expert`, `order_assistant`, … |
| **Tool** | Something an agent may ask the website to do, like "read the menu" | `website_get_bakery_info`, `website_add_to_cart` |
| **Agent network** | A team of agents that pass work to each other | `lumen_lane_bakery.network.json` |
| **Front agent** | The team member who talks to you first | `bakery_concierge` |
| **Manifest** | The website's public "table of contents" for its agents | `agent-manifest.json` |
| **BYOK** | *Bring Your Own Key* — you pay the AI company directly | ⚙ Settings in the chat panel |
| **Peer site** | Another website whose agents we may borrow | Riverbend Community Events (port 8081) |
| **Harness** | Safety equipment around the AI so mistakes are caught | Guards, budgets, verifier, eval harness |
| **Drift** | When an AI's behaviour slowly changes or wanders off the rules | Measured by the eval harness |

## 3. A restaurant analogy

Imagine the website is a restaurant:

- The **concierge** at the door (front agent) listens to what you want and sends you to the right person.
- The **menu expert** only answers from the printed menu. If it isn't printed, they say "we don't have that".
- The **order assistant** writes your order on a ticket — but **you must sign the ticket** before the kitchen cooks.
- A **neighbour's tourist desk** (peer site) can tell you about local events — but only if you say
  "yes, you may ask them", and they never see your wallet (your API key).
- A **manager with a checklist** (the harness) watches everyone: checks every ticket is filled in correctly, stops
  anyone who takes too long, and crosses out any price on a receipt that isn't on the menu.

## 4. What happens when you type "Place my order for pickup, my name is Sam Lee"

```text
 You ──► Chat panel ──► Runtime (in your browser)
                          │
                          ├─1─► Input guard: removes pasted secrets, trims very long text
                          ├─2─► Concierge agent ──(AI call to OpenAI)──► "this is an order → order_assistant"
                          ├─3─► Order assistant ──(AI call)──► "read the cart first"
                          │        └─► Guard chain ✔ ─► website_get_bakery_info → cart, version 7
                          ├─4─► Order assistant ──(AI call)──► "place_demo_order(Sam Lee, pickup, version 7)"
                          │        └─► Guard chain: arguments valid? ✔  already done? no  page changed? no
                          │             └─► REVIEW DIALOG shown to YOU: items, total, name, "demo only"
                          │                   You click Approve ✔ ──► page changed meanwhile? no ──► order recorded
                          ├─5─► Output verifier: every $ amount and order number is in the website data? ✔
                          └─6─► Answer + green receipt card shown; the page's cart and receipt update too
```

If you click **Reject**, nothing changes. If you changed the cart while the dialog was open, the runtime notices the
**version** changed and refuses to run the old order ("stale state") — you'll be asked again.

## 5. Why the AI can't "just do things"

The AI only **suggests** actions in a structured format (like filling a form). The **runtime** — ordinary,
predictable code in your browser — decides whether the suggestion is allowed:

1. Is this tool on the website's approved list? (Unknown tools are refused.)
2. Do the arguments match the tool's form (JSON Schema)? E.g. quantity must be a whole number 1–20.
3. Is the request still inside its budget (time, number of steps, cost)?
4. Is it a consequential action? Then **you** must approve a dialog — the AI cannot click it.
5. Did the page change since the AI read it? Then refuse and re-check.

So even if the AI makes a mistake or is tricked by a sneaky message, the dangerous step never happens on its own.

## 6. Why it's cheap

- **You** pay the AI company directly (BYOK), so the website owner pays nothing.
- Default model **gpt-4o-mini** is one of the cheapest models that uses tools reliably — a typical message costs about
  a tenth to a third of a US cent.
- Agents only receive the data they need (e.g. just the menu, not everything).
- Identical questions are answered from a cache for free; the chat history is capped.
- A per-message **cost budget** (5 cents by default) stops runaway loops.
- **Demo mode** costs nothing at all — great for testing the screens.

---

## 7. For curious coders: the main building blocks

| Block | File | What it does |
|---|---|---|
| Runtime Facade | `site/runtime/engine/agentic-runtime.js` | One `send(text)` method hides everything else |
| Loader + Builder | `site/runtime/network/*` | Downloads and validates the manifest and network, builds a tree of agents |
| Agent loop | `site/runtime/engine/agent-executor.js` | Ask the model → run tools → repeat → verify → answer |
| Providers | `site/runtime/llm/*` | OpenAI-compatible client, demo model, retry/timeout/cache/cost wrappers |
| Guards | `site/runtime/harness/guards.js` | The checklist every tool call goes through |
| Output verifier | `site/runtime/harness/output-validator.js` | Hides invented prices / order numbers / fake "order placed" claims |
| Site actions | `site/site-actions.js` | The only 4 things agents may do on the website |
| Business rules | `site/js/bakery-service.js` | The same rules the page buttons use |

The code uses classic **design patterns** (proven ways to organise code) — e.g. *Strategy* lets you swap OpenAI for
another provider without touching anything else; *Chain of Responsibility* is the guard checklist; *Command* turns
each website action into an object that produces a receipt. See [DESIGN_PATTERNS.md](DESIGN_PATTERNS.md).

## 8. Try it yourself

1. Run `npm start` and open http://127.0.0.1:8080/.
2. Open the assistant, click **Activity** to watch each agent, tool call, cost and safety check live.
3. Click **Run conformance self-test** — 13 automatic safety checks run in your browser.
4. Open http://127.0.0.1:8080/lumen_lane_bakery.network.json — that's the whole agent team, in plain JSON.
   Anyone can read it. That openness is the point.

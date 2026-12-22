# Gang-of-Four Design Patterns Used

Every pattern below solves a concrete problem in this system; none is decorative. Each class's header comment names
its pattern so reviewers can find them with a search for the pattern name.

## Summary table

| # | Pattern (category) | Where | Problem it solves here |
|---|---|---|---|
| 1 | **Facade** (structural) | `engine/agentic-runtime.js` → `AgenticRuntime` | A website needs one call (`send`) instead of wiring 15 subsystems |
| 2 | **Strategy** (behavioural) | `llm/llm-provider.js` + `OpenAICompatibleProvider`, `DemoProvider`, `ScriptedModel` | Swap the inference engine (OpenAI, OpenRouter, Otari, demo, tests) without touching agents |
| 3 | **Adapter** (structural) | `llm/openai-compatible-provider.js` | Converts the OpenAI wire format to the runtime's internal response shape |
| 4 | **Decorator** (structural) | `llm/provider-decorators.js` → Timeout, Retry, CostMeter, Caching | Add one cross-cutting concern at a time around any provider, in any order |
| 5 | **Factory Method** (creational) | `llm/provider-factory.js` → `ProviderFactory.createBase/create` | One place turns visitor settings into a correctly decorated provider |
| 6 | **Abstract Factory** (creational) | `tools/tool-factory.js` → `ToolFactory` | Creates the right *family* of tool (agent, site action, peer, MCP, form, unavailable) for each network node |
| 7 | **Proxy** (structural) | `tools/tool-factory.js` → `GuardedToolProxy` | Same interface as the real tool, but controls access and traces every call |
| 8 | **Chain of Responsibility** (behavioural) | `harness/guards.js` | Each safety rule is one guard; chains differ per tool kind; any guard can stop the call |
| 9 | **Command** (behavioural) | `tools/action-command.js` → `ActionCommand` | A website action as an object with request id, single execution, timeout semantics and a receipt |
| 10 | **State** (behavioural) | `harness/confirmation.js` → `ActionProposal` | Proposal life cycle; illegal transitions (e.g. executing a rejected proposal) are impossible |
| 11 | **Template Method** (behavioural) | `engine/agent-executor.js` → `AgentRun.execute()` | One fixed, safe agent loop; Front/Sub/Peer runs override only prompt-building steps |
| 12 | **Composite** (structural) | `network/network-model.js` → `AgentNode` + leaf refs | An agent network is a tree; agents contain agents, actions, peers, MCP servers uniformly |
| 13 | **Visitor** (behavioural) | `network/network-model.js` → `ModelToolSchemaVisitor`, `InventoryVisitor` | New operations over the tree (schemas for the model, inventory for diagnostics) without editing node classes |
| 14 | **Builder** (creational) | `network/network-builder.js` → `NetworkBuilder` | Step-by-step construction of a validated model; `build()` refuses invalid input |
| 15 | **Observer** (behavioural) | `core/event-bus.js`, `site/js/state-store.js`, `ui/agent-panel.js` | UI/diagnostics react to runtime events; the page re-renders on any state change (agent or human) |
| 16 | **Memento** (behavioural) | `site/js/state-store.js` → `StateMemento` | Snapshot before a mutation, restore on failure: no partial state (NFR-REL-001) |
| 17 | **Singleton** (creational) | `llm/price-catalog.js` → `PriceCatalog.getInstance()`; `site/js/app-instance.js` (module singleton) | One shared price table for cost budgets; one shared store so page and agent see the same cart |

## How they fit together

```text
AgentPanel (Observer of EventBus)
   │ send(text)
   ▼
AgenticRuntime ── FACADE ───────────────────────────────────────────────────────────┐
   │ NetworkLoader ─► NetworkBuilder (BUILDER) ─► NetworkModel (COMPOSITE tree)     │
   │ ProviderFactory (FACTORY METHOD) ─► Caching(CostMeter(Retry(Timeout(           │
   │        OpenAICompatibleProvider (STRATEGY + ADAPTER) ))))  (DECORATORS)        │
   │ AgentExecutor ─► AgentRun.execute()  (TEMPLATE METHOD)                         │
   │        │ ToolFactory (ABSTRACT FACTORY) + ModelToolSchemaVisitor (VISITOR)     │
   │        ▼                                                                        │
   │   GuardedToolProxy (PROXY) ─► Guard ─► Guard ─► … ─► ExecuteHandler            │
   │                               (CHAIN OF RESPONSIBILITY)                         │
   │        ConfirmationGuard ─► ActionProposal (STATE)                              │
   │        ExecuteHandler ─► ActionCommand (COMMAND) ─► BakeryService               │
   │                                           └► StateStore (OBSERVER + MEMENTO)    │
   │ PriceCatalog (SINGLETON) used by CostMeter                                      │
   └────────────────────────────────────────────────────────────────────────────────┘
```

## Pattern notes and extension points

- **Add a new LLM vendor** with a non-OpenAI API: write one new `LlmProvider` subclass (Strategy/Adapter) and one
  `case` in `ProviderFactory.createBase`. No agent, guard or UI change.
- **Add a new safety rule** (e.g. per-origin rate limit): write a `Guard` subclass and insert it into the chain in
  `ToolFactory.#chainFor`. Unit-test it alone.
- **Add a new output check** (e.g. "never mention competitor X"): write an object with `check(text, ledger)` and add it
  to the `OutputValidator` rule list (rules are Strategy objects).
- **Add a new tool family** (e.g. A2A remote agents): add a leaf class + `visitX` in the visitors and a real tool class
  in the Abstract Factory.
- **Add a new website action**: add a definition in `site/site-actions.js`, list it in the manifest `agentTools`
  (+ `effects`), reference `website_<name>` from an agent, run `npm run validate` and add a test (NFR-MAI-004).

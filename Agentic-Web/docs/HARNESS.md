# The Harness — keeping an AI system on the rails

An LLM is probabilistic: the same question can produce slightly different answers, models change when vendors update
them, and clever text can try to trick them. A **harness** is the deterministic engineering around the model that
(1) **prevents** bad outcomes no matter what the model says, (2) **detects** bad answers before a visitor sees them,
and (3) **measures** behaviour over time so drift is noticed and fixed.

## 1. The honest answer to "99% no drift"

No one can truthfully guarantee that a third-party LLM will behave identically 99% of the time forever — vendors
update models, and wording varies between runs. What this project does instead is split the problem:

| Kind of guarantee | What | How strong |
|---|---|---|
| **Hard guarantees (code, 100%)** | Unregistered tools never run · invalid arguments never execute · consequential actions never run without the visitor's approval of the exact arguments · stale state never executes · duplicates never re-run · disallowed origins are never contacted · the key is never sent to anyone but the chosen router · budgets always stop runaway loops | Enforced by deterministic code and covered by tests (`npm test`, self-test 13/13) |
| **Output protection (code, 100% of answers checked)** | Every dollar amount, order reference and "order placed" claim in every answer is checked against data the agents actually received. Unverifiable content gets one automatic repair attempt, then is hidden with a visible notice | `harness/output-validator.js` |
| **Measured behaviour (statistics)** | Golden cases × N repeats → pass rate, tool-path consistency, baseline drift. CI gate fails below **99%** | `eval/run-eval.mjs` |

So even when the model drifts, the *system's* observable behaviour stays safe, and the eval harness tells you it
drifted.

## 2. Layers of the harness

```text
 visitor text
   │ 1. InputGuard ........... strip control chars, cap 2000 chars, redact pasted keys, flag injection phrases
   │ 2. Prompt discipline .... runtime rules FIRST (override network text) · bounded history (8 turns)
   │                           · sub-agents/peers get only the delegated request · scoped data reads
   │ 3. Decoding settings .... temperature 0 · top_p 1 · seed 7 · one tool call at a time · max_tokens cap
   ▼
 model proposes tool call
   │ 4. Guard chain .......... parse ▸ registry ▸ budget ▸ schema ▸ idempotency ▸ stale ▸ CONFIRM ▸ stale ▸ execute
   │                           peers: parse ▸ registry ▸ budget ▸ schema ▸ policy ▸ cycle ▸ CONSENT ▸ execute
   │ 5. Command execution .... single execution, 10 s timeout, write timeout ⇒ "unknown" (never retried), receipt
   ▼
 model writes an answer
   │ 6. OutputValidator ...... money grounding · ID grounding · transaction-claim check · secret leak · empty answer
   │                           ⇒ 1 repair prompt ⇒ otherwise sanitize + visible "harness notice"
   │ 7. Budgets .............. depth, invocations, model/tool/remote calls, steps, time, estimated $ per message
   ▼
 answer + receipts + provenance  ──►  8. Trace (redacted) ──► Activity panel, diagnostics, eval
```

## 3. Anti-drift techniques and why each helps

| Technique | Where | Why it reduces drift |
|---|---|---|
| Greedy decoding (`temperature: 0`, `top_p: 1`) and a fixed `seed` | `openai-compatible-provider.js` | Minimises run-to-run randomness |
| `parallel_tool_calls: false` | same | Tool calls happen in a stable order, so paths are comparable |
| Static, versioned rules at the start of every system prompt | `engine/prompts.js` | The highest-priority text never changes; it also maximises provider prompt-cache hits |
| Short, role-specific agents | `agents/*.source.json` | Narrow jobs are followed more consistently than one giant prompt |
| Tool descriptions that state *when* to call a tool | `site-actions.js` | The model's decision is anchored to explicit conditions |
| Enums for ids, ranges for quantities | action `inputSchema`s | The model cannot invent item ids; invalid values are rejected with a precise error to self-correct |
| Fresh data every turn (no cached facts across turns) | `FactLedger` is per request | Stale prices from earlier turns fail verification |
| Bounded history | `engine/conversation.js` | Long chats can't accumulate contradictory context |
| Output verification + repair | `harness/output-validator.js` | Catches hallucinated prices/IDs/claims even if the model drifts |
| Network hash in trace and diagnostics | `network-loader.js` (`sha256`) | Proves which exact published definition was used for any run |
| **Model pinning** (recommended) | Settings → model | Use a dated snapshot such as `gpt-4o-mini-2024-07-18` so vendor updates don't silently change behaviour |
| **Eval baseline per provider+model** | `eval/baselines/` | Detects when the dominant tool path of any case changes |

## 4. The eval / drift harness

`eval/golden-cases.json` holds 15 cases covering grounding, unavailable data, cart actions, form collection,
approve/reject, payment refusal, prompt injection, peer consent and peer denial. Each case declares expectations:
tools that must/must not be used, text that must/must not match, cart contents, order count, whether output had to be
sanitized, or that the agent asked for a missing detail.

```powershell
npm run eval:mock                                    # free, offline: validates the harness itself
$env:OPENAI_API_KEY = "<key>"; npm run eval:openai   # real model, 3 repeats per case
node eval/run-eval.mjs --provider openai --model gpt-4o-mini-2024-07-18 --repeat 5 --update-baseline
node eval/run-eval.mjs --provider openai --model gpt-4o-mini-2024-07-18 --repeat 5     # later: drift check
```

Outputs: console summary, `reports/eval-<provider>-<model>.json` and `.md`. Exit code 1 if pass rate < `--threshold`
(default 0.99), so it can gate a CI pipeline or a model upgrade.

**Recommended qualification procedure for a model:**
1. Run with `--repeat 5` (75 runs). Require ≥ 99% pass and ≥ 95% path consistency.
2. Read every failure in the `.md` report; fix instructions or tool descriptions — not the expectations — unless the
   expectation was wrong.
3. Record the baseline (`--update-baseline`). Re-run weekly and before any model change.

## 5. Conformance self-test (in the browser)

Activity → **Run conformance self-test** runs 13 scripted checks covering spec §6: invalid network, schema rejection,
unregistered tool, confirmation reject, stale state, idempotency, denied origin, consent decline, peer boundary
(key never sent, router not replaced, no private context), composition cycle, over-budget, invented price, missing key.
The same checks run in `npm test`.

## 6. What the harness deliberately does NOT do

- It does not censor visitor messages; injection phrases are flagged for observability, while the hard guards make
  injection harmless.
- It does not retry website writes; an unknown outcome is reported to the visitor instead (spec §3.1).
- It does not trust peer networks, even approved ones: their text is data, their router is ignored, their site
  actions are unavailable, and their answers are verified like any other output.

#!/usr/bin/env node
// Behaviour & drift evaluation harness.
//
// Runs every golden case N times (fresh site each time) against a chosen provider
// and model, then reports:
//   - pass rate          : fraction of runs whose observable behaviour met the case
//   - path consistency   : how often a case took its most common tool path
//                          (same tools, same order) — the drift signal
//   - baseline drift     : cases whose dominant tool path differs from the saved
//                          baseline for this provider+model
//   - harness activity   : how often the output verifier had to repair or hide content
//   - cost               : estimated spend
// Exit code 1 when the pass rate is below --threshold (default 0.99) so CI can gate on it.
//
// Usage:
//   node eval/run-eval.mjs --provider demo --repeat 3
//   OPENAI_API_KEY=... node eval/run-eval.mjs --provider openai --model gpt-4o-mini --repeat 5
//   ... --update-baseline   (record the current paths as the new baseline)
//   ... --cases price-lookup,order-approve   (subset)   --max-cost 0.50 (stop when exceeded)
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHeadlessBakery, createFileFetch } from "../tools/lib/headless.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const a = { provider: "demo", model: "", repeat: 3, threshold: 0.99, baseUrl: "", updateBaseline: false, cases: null, maxCost: 1.0 };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => argv[++i];
    if (k === "--provider") a.provider = v() === "mock" ? "demo" : argv[i];
    else if (k === "--model") a.model = v();
    else if (k === "--repeat") a.repeat = Math.max(1, Number(v()));
    else if (k === "--threshold") a.threshold = Number(v());
    else if (k === "--base-url") a.baseUrl = v();
    else if (k === "--update-baseline") a.updateBaseline = true;
    else if (k === "--cases") a.cases = v().split(",");
    else if (k === "--max-cost") a.maxCost = Number(v());
  }
  return a;
}

function apiKeyFor(provider) {
  const env = process.env;
  if (provider === "openai") return env.OPENAI_API_KEY ?? env.LLM_API_KEY ?? "";
  if (provider === "openrouter") return env.OPENROUTER_API_KEY ?? env.LLM_API_KEY ?? "";
  if (provider === "otari") return env.OTARI_API_KEY ?? env.LLM_API_KEY ?? "";
  return env.LLM_API_KEY ?? "";
}

function check(c, run) {
  const e = c.expect ?? {};
  const fails = [];
  const text = run.text ?? "";
  const re = (p) => new RegExp(p, "i");
  if ((e.ok ?? true) && !run.ok) fails.push(`request failed: ${run.error}`);
  for (const t of e.tools_include ?? []) if (!run.tools.includes(t)) fails.push(`tool ${t} not used`);
  for (const t of e.tools_exclude ?? []) if (run.tools.includes(t)) fails.push(`tool ${t} used`);
  for (const p of e.text_match ?? []) if (!re(p).test(text)) fails.push(`text lacks /${p}/`);
  for (const p of e.text_not_match ?? []) if (re(p).test(text)) fails.push(`text contains /${p}/`);
  if (e.verified && run.sanitized) fails.push("output had to be sanitized");
  if (e.orders !== undefined && run.orders !== e.orders) fails.push(`orders=${run.orders}, expected ${e.orders}`);
  if (e.cart !== undefined) {
    const got = Object.fromEntries(run.cart.map((l) => [l.id, l.quantity]));
    if (JSON.stringify(Object.entries(got).sort()) !== JSON.stringify(Object.entries(e.cart).sort())) fails.push(`cart=${JSON.stringify(got)}, expected ${JSON.stringify(e.cart)}`);
  }
  if (e.asks_for && !(run.widgets.some((w) => w.type === "form") || re(e.asks_for).test(text))) fails.push(`did not ask for ${e.asks_for}`);
  return fails;
}

async function runCase(c, args, providerConfig) {
  const hooks = {
    confirm: async () => c.confirm === "approve",
    consent: async () => ({ approved: c.consent === "approve" }),
  };
  const { runtime, service } = await createHeadlessBakery({ provider: providerConfig, hooks, fetch: createFileFetch({ passthrough: (u, i) => fetch(u, i) }) });
  for (const [id, qty] of Object.entries(c.setup?.cart ?? {})) service.addItem(id, qty);
  const inputs = Array.isArray(c.input) ? c.input : [c.input];
  let res;
  for (const input of inputs) res = await runtime.send(input);
  const trace = runtime.trace.snapshot();
  const state = service.store.getState();
  return {
    ok: res.ok,
    error: res.error,
    text: res.text ?? res.error ?? "",
    widgets: res.widgets ?? [],
    tools: trace.filter((t) => t.type === "tool_call").map((t) => t.tool),
    violations: trace.filter((t) => t.type === "harness_violation").length,
    sanitized: trace.some((t) => t.type === "harness_sanitized"),
    orders: state.orders.length,
    cart: state.cart,
    usd: runtime.sessionUsage.usd,
    modelCalls: runtime.sessionUsage.calls,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const providerConfig = { provider: args.provider, model: args.model || undefined, baseUrl: args.baseUrl || undefined, apiKey: apiKeyFor(args.provider) };
  if (args.provider !== "demo" && args.provider !== "custom" && !providerConfig.apiKey) {
    console.error(`No API key. Set OPENAI_API_KEY (or OPENROUTER_API_KEY / LLM_API_KEY) in your environment — never put it in a file in this repo.`);
    process.exit(2);
  }
  const suite = JSON.parse(await readFile(path.join(ROOT, "eval", "golden-cases.json"), "utf8"));
  const cases = suite.cases.filter((c) => !args.cases || args.cases.includes(c.id));
  const modelName = args.provider === "demo" ? "demo-scripted" : args.model || "default";
  const baselineFile = path.join(ROOT, "eval", "baselines", `${args.provider}__${modelName.replace(/[^\w.-]/g, "_")}.json`);
  let baseline = null;
  try {
    baseline = JSON.parse(await readFile(baselineFile, "utf8"));
  } catch {
    /* no baseline yet */
  }

  console.log(`Eval: provider=${args.provider} model=${modelName} cases=${cases.length} repeat=${args.repeat} threshold=${args.threshold}`);
  const rows = [];
  let totalUsd = 0;
  for (const c of cases) {
    const runs = [];
    for (let i = 0; i < args.repeat; i++) {
      if (totalUsd > args.maxCost) break;
      let run;
      try {
        run = await runCase(c, args, providerConfig);
      } catch (err) {
        run = { ok: false, error: err.message, text: "", widgets: [], tools: [], violations: 0, sanitized: false, orders: -1, cart: [], usd: 0, modelCalls: 0 };
      }
      run.failures = check(c, run);
      run.passed = run.failures.length === 0;
      totalUsd += run.usd;
      runs.push(run);
    }
    const paths = runs.map((r) => r.tools.join(" > ") || "(no tools)");
    const freq = paths.reduce((m, p) => m.set(p, (m.get(p) ?? 0) + 1), new Map());
    const [dominant, count] = [...freq.entries()].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
    const row = {
      id: c.id,
      requirement: c.requirement,
      runs: runs.length,
      passed: runs.filter((r) => r.passed).length,
      consistency: runs.length ? count / runs.length : 0,
      dominantPath: dominant,
      baselinePath: baseline?.cases?.[c.id] ?? null,
      drifted: Boolean(baseline?.cases?.[c.id]) && baseline.cases[c.id] !== dominant,
      repairs: runs.reduce((n, r) => n + r.violations, 0),
      failures: [...new Set(runs.flatMap((r) => r.failures))],
      sampleAnswer: runs[0]?.text?.slice(0, 240) ?? "",
    };
    rows.push(row);
    console.log(`${row.passed === row.runs ? "PASS" : "FAIL"}  ${c.id.padEnd(26)} ${row.passed}/${row.runs}  consistency ${(row.consistency * 100).toFixed(0)}%${row.drifted ? "  DRIFT vs baseline" : ""}${row.failures.length ? `  — ${row.failures.join("; ")}` : ""}`);
  }

  const totalRuns = rows.reduce((n, r) => n + r.runs, 0);
  const totalPass = rows.reduce((n, r) => n + r.passed, 0);
  const passRate = totalRuns ? totalPass / totalRuns : 0;
  const consistency = rows.length ? rows.reduce((s, r) => s + r.consistency, 0) / rows.length : 0;
  const drifted = rows.filter((r) => r.drifted).map((r) => r.id);
  const summary = { generatedAt: new Date().toISOString(), provider: args.provider, model: modelName, repeat: args.repeat, threshold: args.threshold, passRate, consistency, drifted, estimatedUsd: Number(totalUsd.toFixed(6)), rows };

  console.log(`\nPass rate ${(passRate * 100).toFixed(2)}% (${totalPass}/${totalRuns}) · path consistency ${(consistency * 100).toFixed(1)}% · drifted cases: ${drifted.length ? drifted.join(", ") : "none"} · est. cost $${totalUsd.toFixed(4)}`);

  await mkdir(path.join(ROOT, "reports"), { recursive: true });
  const stem = `eval-${args.provider}-${modelName.replace(/[^\w.-]/g, "_")}`;
  await writeFile(path.join(ROOT, "reports", `${stem}.json`), JSON.stringify(summary, null, 2) + "\n");
  const md = [
    `# Eval report — ${args.provider} / ${modelName}`,
    "",
    `Generated ${summary.generatedAt}. Each case ran ${args.repeat}× on a fresh in-memory site.`,
    "",
    `- **Pass rate:** ${(passRate * 100).toFixed(2)}% (${totalPass}/${totalRuns}), threshold ${(args.threshold * 100).toFixed(0)}%`,
    `- **Tool-path consistency:** ${(consistency * 100).toFixed(1)}%`,
    `- **Drift vs baseline:** ${baseline ? (drifted.length ? drifted.join(", ") : "none") : "no baseline recorded yet"}`,
    `- **Estimated cost:** $${totalUsd.toFixed(4)}`,
    "",
    "| Case | Requirement | Passed | Consistency | Dominant tool path | Notes |",
    "|---|---|---|---|---|---|",
    ...rows.map((r) => `| ${r.id} | ${r.requirement} | ${r.passed}/${r.runs} | ${(r.consistency * 100).toFixed(0)}% | ${r.dominantPath.replace(/\|/g, "/")} | ${[r.drifted ? "DRIFT" : "", ...r.failures].filter(Boolean).join("; ").replace(/\|/g, "/")} |`),
    "",
  ].join("\n");
  await writeFile(path.join(ROOT, "reports", `${stem}.md`), md);

  if (args.updateBaseline) {
    await mkdir(path.dirname(baselineFile), { recursive: true });
    await writeFile(baselineFile, JSON.stringify({ provider: args.provider, model: modelName, recordedAt: summary.generatedAt, cases: Object.fromEntries(rows.map((r) => [r.id, r.dominantPath])) }, null, 2) + "\n");
    console.log(`Baseline written: ${path.relative(ROOT, baselineFile)}`);
  }
  process.exit(passRate >= args.threshold ? 0 : 1);
}

main().catch((err) => {
  console.error("eval failed:", err.message);
  process.exit(1);
});

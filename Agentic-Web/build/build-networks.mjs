#!/usr/bin/env node
// Build step: resolve authoring-time substitutions into the published, data-only
// network JSON (FR-NET-010/011, spec §2 "resolved network definition").
//
//   agents/<name>.source.json  --(resolve commondefs.replacement_strings)-->  <site>/<name>.network.json
//
// Neuro SAN HOCON authoring uses `commondefs.replacement_strings` with {key}
// placeholders. JSON is valid HOCON, so the sources are JSON; this script expands
// every {key}, drops `commondefs`, and refuses to publish anything unresolved.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TARGETS = [
  { source: "agents/lumen_lane_bakery.source.json", out: "site/lumen_lane_bakery.network.json" },
  { source: "agents/riverbend_events.source.json", out: "peer/riverbend_events.network.json" },
];

export function resolveNetwork(src) {
  const replacements = src.commondefs?.replacement_strings ?? {};
  // Replacement values may themselves contain placeholders: resolve to a fixed point.
  const expand = (text, depth = 0) => {
    if (depth > 5) throw new Error("replacement_strings nest too deeply (cycle?)");
    const next = text.replace(/\{([a-z][a-z0-9_]*)\}/g, (m, key) => (key in replacements ? replacements[key] : m));
    return next === text ? next : expand(next, depth + 1);
  };
  const walk = (v) => {
    if (typeof v === "string") return expand(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([k]) => k !== "commondefs").map(([k, x]) => [k, walk(x)]));
    return v;
  };
  const resolved = walk(src);
  const leftover = JSON.stringify(resolved).match(/\{([a-z][a-z0-9_]*)\}/);
  if (leftover && leftover[1] in replacements) throw new Error(`unresolved placeholder ${leftover[0]}`);
  return resolved;
}

async function main() {
  for (const t of TARGETS) {
    const src = JSON.parse(await readFile(path.join(root, t.source), "utf8"));
    const resolved = resolveNetwork(src);
    await writeFile(path.join(root, t.out), JSON.stringify(resolved, null, 2) + "\n", "utf8");
    console.log(`built ${t.out}  (${resolved.tools.length} agents)`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error("build failed:", err.message);
    process.exit(1);
  });
}

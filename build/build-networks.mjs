#!/usr/bin/env node
// Build step: resolve authoring-time substitutions into the published, data-only
// network JSON (FR-NET-010/011, spec §2 "resolved network definition").
//
//   agents/<name>.source.json  --(resolve commondefs.replacement_strings)-->  <site>/<name>.network.json
//
// Neuro SAN HOCON authoring uses `commondefs.replacement_strings` with {key}
// placeholders. JSON is valid HOCON, so the sources are JSON; this script expands
// every {key}, drops `commondefs`, and refuses to publish anything unresolved.
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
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
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([k]) => k !== "commondefs").map(([k, x]) => [expand(k), walk(x)]));
    return v;
  };
  const resolved = walk(src);
  const leftover = JSON.stringify(resolved).match(/\{([a-z][a-z0-9_]*)\}/);
  if (leftover && leftover[1] in replacements) throw new Error(`unresolved placeholder ${leftover[0]}`);
  return resolved;
}

async function main() {
  const vercelHost = process.env.VERCEL_ENV === "production"
    ? (process.env.VERCEL_PROJECT_PRODUCTION_URL ?? process.env.VERCEL_URL)
    : (process.env.VERCEL_URL ?? process.env.VERCEL_PROJECT_PRODUCTION_URL);
  const configuredPeer = process.env.PEER_ORIGIN
    ?? (process.env.PEER_HOST ? `https://${process.env.PEER_HOST}` : undefined)
    ?? (vercelHost ? `https://${vercelHost}/peer` : undefined)
    ?? "http://127.0.0.1:8081";
  const peerUrl = new URL(configuredPeer);
  if (peerUrl.protocol !== "https:" && peerUrl.hostname !== "localhost" && peerUrl.hostname !== "127.0.0.1") {
    throw new Error("PEER_ORIGIN must use HTTPS outside local development.");
  }
  const peerOrigin = peerUrl.origin;
  const peerBase = `${peerOrigin}${peerUrl.pathname.replace(/\/+$/, "")}`;
  const peerToolUrl = `${peerBase}/riverbend_events`;
  for (const t of TARGETS) {
    const src = JSON.parse(await readFile(path.join(root, t.source), "utf8"));
    if (t.source === "agents/lumen_lane_bakery.source.json") {
      src.commondefs.replacement_strings.peer_url = peerToolUrl;
    }
    const resolved = resolveNetwork(src);
    await writeFile(path.join(root, t.out), JSON.stringify(resolved, null, 2) + "\n", "utf8");
    console.log(`built ${t.out}  (${resolved.tools.length} agents)`);
  }

  const manifestPath = path.join(root, "site/agent-manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.allowed_peers = [peerOrigin];
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  const linksPath = path.join(root, "site/links.json");
  const links = JSON.parse(await readFile(linksPath, "utf8"));
  links.networks.lumen_lane_bakery.riverbend_events = peerToolUrl;
  await writeFile(linksPath, `${JSON.stringify(links, null, 2)}\n`, "utf8");

  // Vercel's static output is site/. Include the peer's public files there so a
  // single Vercel project can serve both the bakery and its same-deployment peer.
  const peerOutput = path.join(root, "site/peer");
  await mkdir(peerOutput, { recursive: true });
  await cp(path.join(root, "peer"), peerOutput, { recursive: true, force: true });
  console.log(`configured peer: ${peerToolUrl}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error("build failed:", err.message);
    process.exit(1);
  });
}

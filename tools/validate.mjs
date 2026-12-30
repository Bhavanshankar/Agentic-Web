#!/usr/bin/env node
// Pre-deployment configuration validator (FR-ADM-001, doc §17.1).
// Uses the SAME validators the browser runtime uses, plus repository-wide
// checks: secret scan of every public file, unresolved substitutions, local
// paths, schema validity, reference resolution and peer-policy consistency.
// Writes reports/validation-report.json and exits non-zero on any error.
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateManifest, validateNetworkDefinition, classifyToolRef, scanPublicArtifact } from "../site/runtime/network/definition-validator.js";
import { checkSchemaDefinition } from "../site/runtime/schema/json-schema.js";
import { containsSecret } from "../site/runtime/core/redact.js";
import { createSiteActions } from "../site/site-actions.js";
import { BakeryService } from "../site/js/bakery-service.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITES = [
  { dir: "site", origin: "http://127.0.0.1:8080" },
  { dir: "peer", origin: "http://127.0.0.1:8081" },
];
const checks = [];
const record = (site, check, ok, detail = "") => checks.push({ site, check, ok, detail });

async function listFiles(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(p)));
    else out.push(p);
  }
  return out;
}

async function validateSite({ dir, origin }) {
  const base = path.join(ROOT, dir);
  const readJson = async (rel) => JSON.parse(await readFile(path.join(base, rel), "utf8"));

  let manifest;
  try {
    manifest = await readJson("agent-manifest.json");
    record(dir, "agent-manifest.json is valid JSON", true);
  } catch (err) {
    record(dir, "agent-manifest.json is valid JSON", false, err.message);
    return;
  }
  const m = validateManifest(manifest);
  record(dir, "manifest required fields (networks, front_man, hocon, peer policy, actions)", m.errors.length === 0, m.errors.join("; "));
  if (m.warnings.length) record(dir, "manifest warnings", true, m.warnings.join("; "));

  const actionNames = manifest.actions?.agentTools ?? [];
  if (dir === "site") {
    const defs = createSiteActions(new BakeryService());
    const registered = defs.map((d) => d.name);
    const missing = actionNames.filter((n) => !registered.includes(n));
    record(dir, "every manifest agentTools entry is registered by the action module", missing.length === 0, missing.join(", "));
    for (const d of defs) {
      const errs = checkSchemaDefinition(d.inputSchema);
      record(dir, `action ${d.name}: inputSchema is valid JSON Schema`, errs.length === 0, errs.join("; "));
      record(dir, `action ${d.name}: effect classified (${d.effect})`, ["read", "write", "irreversible"].includes(d.effect));
      if (d.effect === "irreversible") record(dir, `action ${d.name}: consequential action has preview() for review dialog`, typeof d.preview === "function");
      if (manifest.actions?.effects?.[d.name]) record(dir, `action ${d.name}: manifest effect matches code`, manifest.actions.effects[d.name] === d.effect);
    }
  }

  for (const entry of manifest.networks ?? []) {
    let def;
    try {
      def = await readJson(entry.hocon);
      record(dir, `${entry.hocon} is valid JSON`, true);
    } catch (err) {
      record(dir, `${entry.hocon} is valid JSON`, false, err.message);
      continue;
    }
    let links = {};
    try {
      links = (await readJson("links.json")).networks?.[entry.name] ?? {};
    } catch {
      /* optional */
    }
    const v = validateNetworkDefinition(def, { frontMan: entry.front_man, actionNames, links });
    record(dir, `${entry.name}: network definition conforms (unique names, descriptions, schemas, instructions, tools, resolved)`, v.errors.length === 0, v.errors.join("; "));
    if (v.warnings.length) record(dir, `${entry.name}: warnings`, true, v.warnings.join("; "));
    record(dir, `${entry.name}: front agent "${entry.front_man}" resolves`, def.tools?.some((a) => a.name === entry.front_man));
    const agentNames = new Set(def.tools.map((a) => a.name));
    record(dir, `${entry.name}: has at least two agents (spec §6)`, agentNames.size >= 2, `${agentNames.size} agents`);
    for (const a of def.tools) {
      for (const ref of a.tools) {
        const c = classifyToolRef(ref, { agentNames, links });
        if (c.kind === "peer") {
          const peerOrigin = new URL(c.url).origin;
          const allowed = manifest.peer_policy?.mode === "open" || (manifest.allowed_peers ?? []).includes(peerOrigin) || peerOrigin === origin;
          record(dir, `${a.name}: peer ${c.url} is permitted by peer policy`, allowed, allowed ? "" : `${peerOrigin} missing from allowed_peers`);
        }
      }
    }
  }

  // Secret / local-path / env scan of EVERY public file (17.1, NFR-SEC-001).
  const files = await listFiles(base);
  const offenders = [];
  for (const f of files) {
    if (!/\.(json|js|mjs|html|css|txt|md|svg)$/.test(f)) continue;
    const text = await readFile(f, "utf8");
    if (containsSecret(text)) offenders.push(path.relative(ROOT, f));
    if (f.endsWith(".json")) {
      try {
        const errs = scanPublicArtifact(JSON.parse(text), path.basename(f));
        if (errs.length) offenders.push(...errs);
      } catch {
        offenders.push(`${path.relative(ROOT, f)} is not valid JSON`);
      }
    }
  }
  record(dir, `no credentials, local paths or env substitutions in ${files.length} public files`, offenders.length === 0, offenders.join("; "));
}

for (const s of SITES) await validateSite(s);

const failed = checks.filter((c) => !c.ok);
for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  [${c.site}] ${c.check}${c.detail ? `  — ${c.detail}` : ""}`);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
await mkdir(path.join(ROOT, "reports"), { recursive: true });
await writeFile(
  path.join(ROOT, "reports", "validation-report.json"),
  JSON.stringify({ generatedAt: new Date().toISOString(), passed: checks.length - failed.length, total: checks.length, checks }, null, 2) + "\n",
);
process.exit(failed.length ? 1 : 0);

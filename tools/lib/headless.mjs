// Headless harness helpers shared by tests and the eval harness:
//  - createFileFetch(): a fetch() that serves the site/ and peer/ folders from disk
//    as if they were hosted on their two origins, and records every request
//    (so tests can prove what was or was not contacted, and with which headers).
//  - createHeadlessBakery(): a full AgenticRuntime wired to a fresh in-memory
//    bakery, exactly like the browser page but without a DOM.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AgenticRuntime } from "../../site/runtime/engine/agentic-runtime.js";
import { BakeryService } from "../../site/js/bakery-service.js";
import { StateStore } from "../../site/js/state-store.js";
import { createSiteActions } from "../../site/site-actions.js";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const SITE_ORIGIN = "http://127.0.0.1:8080";
export const PEER_ORIGIN = "http://127.0.0.1:8081";

export function createFileFetch({ origins = { [SITE_ORIGIN]: "site", [PEER_ORIGIN]: "peer" }, overrides = {}, passthrough = null } = {}) {
  const log = [];
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    log.push({ url: u.href, origin: u.origin, method: init.method ?? "GET", headers: { ...(init.headers ?? {}) }, credentials: init.credentials, body: init.body });
    if (overrides[u.href]) {
      const o = overrides[u.href];
      const body = typeof o === "string" ? o : JSON.stringify(o);
      return new Response(body, { status: 200, headers: { "Content-Type": "application/json" } });
    }
    const dir = origins[u.origin];
    if (!dir) {
      if (passthrough) return passthrough(url, init);
      throw new TypeError(`fetch failed: ${u.origin} unreachable (test fetch)`);
    }
    const rel = decodeURIComponent(u.pathname).replace(/^\/+/, "");
    const file = path.join(ROOT, dir, rel);
    if (!file.startsWith(path.join(ROOT, dir))) return new Response("forbidden", { status: 403 });
    try {
      const text = await readFile(file, "utf8");
      return new Response(text, { status: 200, headers: { "Content-Type": "application/json" } });
    } catch {
      return new Response("not found", { status: 404 });
    }
  };
  return { fetchFn, log };
}

export async function createHeadlessBakery({ provider = { provider: "demo" }, hooks = {}, limits, fetch, settings } = {}) {
  const service = new BakeryService(new StateStore());
  const { fetchFn, log } = fetch ?? createFileFetch();
  const runtime = await AgenticRuntime.create({
    siteBase: `${SITE_ORIGIN}/`,
    fetchFn,
    hooks,
    provider,
    limits,
    settings,
    registerActions: (registry) => {
      for (const a of createSiteActions(service)) registry.register(a);
      registry.setStateVersionProvider(() => service.version);
    },
  });
  return { runtime, service, fetchLog: log };
}

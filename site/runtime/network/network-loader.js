// Loads agent-manifest.json and network definitions over HTTP(S) (FR-RUN-002,
// spec §3.2 "Published network resolution" and "Definition fetch").
// Public artifacts are always fetched WITHOUT credentials (spec §3.4).
import { AgenticError, ErrorCode } from "../core/errors.js";
import { validateManifest, NAME_RE } from "./definition-validator.js";
import { NetworkBuilder } from "./network-builder.js";

const MAX_ARTIFACT_BYTES = 512 * 1024;

/** Split a peer-network URL into origin, site base and network name (spec §3.2 step 1). */
export function parseNetworkUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new AgenticError(ErrorCode.NETWORK_LOAD, `"${url}" is not a valid URL`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new AgenticError(ErrorCode.PERMISSION, `Only http(s) network URLs are allowed, got ${u.protocol}`);
  if (u.username || u.password) throw new AgenticError(ErrorCode.PERMISSION, "Network URLs must not contain credentials");
  const segs = u.pathname.split("/").filter(Boolean);
  const networkName = segs.pop();
  if (!networkName || !NAME_RE.test(networkName)) throw new AgenticError(ErrorCode.NETWORK_LOAD, `URL ${url} does not end with a network name`);
  const base = `${u.origin}/${segs.length ? segs.join("/") + "/" : ""}`;
  return { origin: u.origin, base, networkName, url: `${base}${networkName}` };
}

export async function sha256Hex(text) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const digest = await subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export class NetworkLoader {
  constructor({ fetchFn = globalThis.fetch?.bind(globalThis), timeoutMs = 10_000, trace } = {}) {
    this.fetchFn = fetchFn;
    this.timeoutMs = timeoutMs;
    this.trace = trace;
    this.manifestCache = new Map();
  }

  async fetchJson(url, { expectOrigin = null, optional = false } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const span = this.trace?.span("artifact_fetch", { url });
    let res;
    try {
      res = await this.fetchFn(url, {
        method: "GET",
        credentials: "omit",
        cache: "no-cache",
        redirect: "follow",
        referrerPolicy: "no-referrer",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
    } catch (err) {
      span?.end({ status: "error" });
      if (controller.signal.aborted) throw new AgenticError(ErrorCode.TIMEOUT, `Timed out loading ${url}`);
      throw new AgenticError(ErrorCode.CORS, `Could not fetch ${url}. The site may be down or may not allow cross-origin (CORS) access.`, { cause: err });
    } finally {
      clearTimeout(timer);
    }
    if (expectOrigin && res.url && new URL(res.url).origin !== expectOrigin) {
      span?.end({ status: "error" });
      // A redirect to another origin is a new destination (spec §5): refuse here.
      throw new AgenticError(ErrorCode.PERMISSION, `${url} redirected to a different origin (${new URL(res.url).origin}); refused.`);
    }
    if (!res.ok) {
      span?.end({ status: "error", httpStatus: res.status });
      if (optional && res.status === 404) return null;
      throw new AgenticError(ErrorCode.NETWORK_LOAD, `HTTP ${res.status} loading ${url}`);
    }
    const text = await res.text();
    if (text.length > MAX_ARTIFACT_BYTES) throw new AgenticError(ErrorCode.NETWORK_INVALID, `${url} is larger than ${MAX_ARTIFACT_BYTES} bytes`);
    try {
      const json = JSON.parse(text);
      span?.end({ status: "ok", bytes: text.length });
      return { json, text };
    } catch {
      span?.end({ status: "error" });
      throw new AgenticError(ErrorCode.NETWORK_INVALID, `${url} is not valid JSON`);
    }
  }

  async loadManifest(base, { expectOrigin = null } = {}) {
    const url = new URL("agent-manifest.json", base).href;
    if (this.manifestCache.has(url)) return this.manifestCache.get(url);
    const { json } = await this.fetchJson(url, { expectOrigin });
    const { errors, warnings } = validateManifest(json);
    if (errors.length) throw new AgenticError(ErrorCode.MANIFEST_INVALID, `${url}: ${errors.slice(0, 5).join("; ")}`, { details: { errors } });
    if (warnings.length) this.trace?.record("manifest_warning", { url, warnings });
    this.manifestCache.set(url, json);
    return json;
  }

  async loadLinks(base, networkName, { expectOrigin = null } = {}) {
    try {
      const res = await this.fetchJson(new URL("links.json", base).href, { optional: true, expectOrigin });
      const map = res?.json?.networks?.[networkName];
      return map && typeof map === "object" ? map : {};
    } catch {
      return {}; // links.json is optional
    }
  }

  /**
   * Resolve and build the exact named network from a manifest.
   * @returns {Promise<{model, manifest, entry}>}
   */
  async loadNetwork({ base, networkName, manifest = null, actionNames = null, allowMissingActions = false, expectOrigin = null }) {
    const m = manifest ?? (await this.loadManifest(base, { expectOrigin }));
    const entry = m.networks.find((n) => n.name === networkName); // exact match only (spec §3.2)
    if (!entry) throw new AgenticError(ErrorCode.NETWORK_LOAD, `No network named "${networkName}" is published at ${base}`);
    const url = new URL(entry.hocon, base).href;
    // Once the manifest identifies the network file, its definition and the
    // optional link map are independent. Fetch them together so a cold peer
    // connection doesn't pay two sequential network waits.
    const [{ json, text }, links] = await Promise.all([
      this.fetchJson(url, { expectOrigin }),
      this.loadLinks(base, networkName, { expectOrigin }),
    ]);
    const builder = new NetworkBuilder(json)
      .withName(networkName)
      .withFrontMan(entry.front_man)
      .withLocation(base)
      .withActionNames(actionNames)
      .allowMissingActions(allowMissingActions)
      .withLinks(links)
      .withManifestEntry(entry);
    const model = builder.build();
    model.hash = await sha256Hex(text);
    if (builder.warnings.length) this.trace?.record("network_warning", { network: networkName, warnings: builder.warnings });
    return { model, manifest: m, entry };
  }
}

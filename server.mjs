#!/usr/bin/env node
// Zero-dependency Node host for the bakery API and static demo sites.
//   http://127.0.0.1:8080  -> site/  (Lumen Lane Bakery, the caller site)
//   http://127.0.0.1:8081  -> peer/  (Riverbend Community Events, the peer site)
// Two ports = two browser origins, so cross-site behaviour (CORS, consent,
// peer policy) is real, not simulated.
//
// Security headers (NFR-SEC-010): a restrictive Content-Security-Policy, nosniff,
// no referrer, no framing. CORS is enabled ONLY for the public agent artifacts
// (manifest, network definitions, links) as the spec requires (§3.3/§3.4);
// action modules and pages stay same-origin.
// Production must use HTTPS (NFR-SEC-009) — see docs/DEPLOYMENT.md.
import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AuditLog } from "./server/audit-log.js";
import { createBakeryApi } from "./server/bakery-api.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const HOST = process.env.HOST ?? "127.0.0.1";
const SERVICE_ROLE = process.env.SERVICE_ROLE ?? "all";
if (!["all", "bakery", "peer"].includes(SERVICE_ROLE)) throw new Error("SERVICE_ROLE must be all, bakery, or peer.");
const SITE_PORT = Number(process.env.SITE_PORT ?? process.env.PORT ?? 8080);
const PEER_PORT = Number(process.env.PEER_PORT ?? process.env.PORT ?? 8081);
const EXTRA_CONNECT = (process.env.EXTRA_CONNECT_SRC ?? "").split(/\s+/).filter(Boolean);
const peerHost = process.env.PEER_HOST;
const peerOrigin = process.env.PEER_ORIGIN ?? (peerHost ? `https://${peerHost}` : undefined);
const peerConnect = peerOrigin ? new URL(peerOrigin).origin : undefined;
let bakeryApi = null;
if (SERVICE_ROLE !== "peer") {
  const auditLog = new AuditLog({
    directory: process.env.AUDIT_LOG_DIR ?? path.join(ROOT, "data", "audit"),
    retentionDays: process.env.AUDIT_RETENTION_DAYS ?? 90,
  });
  await auditLog.init();
  bakeryApi = createBakeryApi({ auditLog });
  const auditRetentionSweep = setInterval(() => {
    auditLog.prune().catch((error) => console.error("Audit retention cleanup failed:", error.message));
  }, 6 * 60 * 60 * 1000);
  auditRetentionSweep.unref();
  console.log(`Audit log ready (metadata only, ${auditLog.retentionDays}-day retention).`);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

const PUBLIC_ARTIFACT = /(^|\/)(agent-manifest\.json|links\.json|agent-mcp\.json|[A-Za-z0-9_-]+\.network\.json)$|^\/\.well-known\//;

function csp() {
  const connect = [
    "'self'",
    "https://api.openai.com",
    "https://openrouter.ai",
    "https://api.otari.ai",
    "https://eu.api.otari.ai",
    ...(peerConnect ? [peerConnect] : []),
    `http://127.0.0.1:${PEER_PORT}`,
    "http://127.0.0.1:4000",
    "http://localhost:4000",
    ...EXTRA_CONNECT,
  ];
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "media-src 'self'",
    `connect-src ${connect.join(" ")}`,
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join("; ");
}

function createServer(dir, label) {
  const base = path.join(ROOT, dir);
  return http.createServer(async (req, res) => {
    const started = Date.now();
    const url = new URL(req.url, `http://${req.headers.host ?? "localhost"}`);
    const send = (status, body, headers = {}) => {
      res.writeHead(status, {
        "Content-Security-Policy": csp(),
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "X-Frame-Options": "DENY",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Permissions-Policy": `camera=(), microphone=${dir === "site" ? "(self)" : "()"}, geolocation=(), payment=()`,
        ...headers,
      });
      res.end(req.method === "HEAD" ? undefined : body);
      if (process.env.QUIET !== "1") console.log(`[${label}] ${req.method} ${url.pathname} ${status} ${Date.now() - started}ms`);
    };

    if (dir === "site" && await bakeryApi(req, res, url)) {
      if (process.env.QUIET !== "1") console.log(`[${label}] ${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms`);
      return;
    }

    const cors = PUBLIC_ARTIFACT.test(url.pathname)
      ? { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS", "Access-Control-Allow-Headers": "Accept", "Access-Control-Max-Age": "600" }
      : {};
    if (req.method === "OPTIONS") return send(204, "", cors);
    if (req.method !== "GET" && req.method !== "HEAD") return send(405, "Method not allowed", { Allow: "GET, HEAD, OPTIONS" });

    let rel;
    try {
      rel = decodeURIComponent(url.pathname);
    } catch {
      return send(400, "Bad request");
    }
    if (rel.includes("\0")) return send(400, "Bad request");
    let file = path.normalize(path.join(base, rel));
    if (!file.startsWith(base + path.sep) && file !== base) return send(403, "Forbidden"); // path traversal guard
    try {
      let info = await stat(file);
      if (info.isDirectory()) {
        file = path.join(file, "index.html");
        info = await stat(file);
      }
      const body = await readFile(file);
      const type = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
      return send(200, body, { "Content-Type": type, "Cache-Control": type.startsWith("application/json") ? "no-cache" : "no-store", ...cors });
    } catch {
      return send(404, "Not found", { "Content-Type": "text/plain; charset=utf-8", ...cors });
    }
  });
}

const servers = SERVICE_ROLE === "all"
  ? [
      [createServer("site", "bakery"), SITE_PORT, "Lumen Lane Bakery (caller site)"],
      [createServer("peer", "events"), PEER_PORT, "Riverbend Community Events (peer site)"],
    ]
  : SERVICE_ROLE === "bakery"
    ? [[createServer("site", "bakery"), SITE_PORT, "Lumen Lane Bakery (caller site)"]]
    : [[createServer("peer", "events"), PEER_PORT, "Riverbend Community Events (peer site)"]];
for (const [server, port, name] of servers) {
  server.on("error", (err) => {
    console.error(`Could not start ${name} on ${HOST}:${port}: ${err.message}`);
    if (err.code === "EADDRINUSE") console.error(`Port ${port} is busy. Set SITE_PORT / PEER_PORT, or stop the other process.`);
    process.exit(1);
  });
  server.listen(port, HOST, () => console.log(`${name}: http://${HOST}:${port}/`));
}
console.log("Press Ctrl+C to stop.");

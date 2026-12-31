import os from "node:os";
import path from "node:path";
import { AuditLog } from "../server/audit-log.js";
import { createBakeryApi } from "../server/bakery-api.js";

// The browser sends each API operation to this one Vercel function. The
// function can reuse its in-memory session map while warm; see deployment docs
// for the serverless lifecycle limits.
let apiPromise;

async function getApi() {
  if (!apiPromise) {
    apiPromise = (async () => {
      const auditLog = new AuditLog({
        directory: process.env.AUDIT_LOG_DIR ?? path.join(os.tmpdir(), "lumen-lane-vercel-audit"),
        retentionDays: process.env.AUDIT_RETENTION_DAYS ?? 90,
      });
      await auditLog.init();
      return createBakeryApi({ auditLog });
    })();
  }
  return apiPromise;
}

export default async function handler(req, res) {
  try {
    const api = await getApi();
    const url = new URL(req.url ?? "/api/index?route=healthz", `https://${req.headers.host ?? "localhost"}`);
    const handled = await api(req, res, url);
    if (!handled && !res.writableEnded) {
      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: false, error: "Not found." }));
    }
  } catch (error) {
    console.error("Bakery API initialization failed:", error.message);
    if (!res.writableEnded) {
      res.writeHead(503, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: false, error: "The bakery API is temporarily unavailable." }));
    }
  }
}

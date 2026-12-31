import { randomBytes } from "node:crypto";
import { BakeryService } from "../site/js/bakery-service.js";
import { StateStore } from "../site/js/state-store.js";
import { createSiteActions } from "../site/site-actions.js";
import { validate } from "../site/runtime/schema/json-schema.js";

const COOKIE = "ll_session";
const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;
const PROPOSAL_TTL_MS = 3 * 60 * 1000;
const MAX_SESSIONS = 5000;
const MAX_BODY_BYTES = 24 * 1024;
const WRITE_ACTIONS = new Set(["add_to_cart", "update_cart", "place_demo_order"]);

const parseCookies = (header = "") => Object.fromEntries(header.split(";").map((part) => {
  const index = part.indexOf("=");
  return index < 0 ? ["", ""] : [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())];
}).filter(([key]) => key));

async function readBody(req) {
  // Vercel's Node handler can provide an already-parsed body, while the local
  // http.Server path exposes the raw async request stream.
  if (Object.hasOwn(req, "body") && req.body !== undefined) {
    const raw = req.body;
    const text = typeof raw === "string" || Buffer.isBuffer(raw) ? String(raw) : JSON.stringify(raw);
    if (Buffer.byteLength(text) > MAX_BODY_BYTES) throw Object.assign(new Error("Request body too large."), { status: 413 });
    try {
      const value = typeof raw === "object" && raw !== null && !Buffer.isBuffer(raw) ? raw : JSON.parse(text);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
      return value;
    } catch {
      throw Object.assign(new Error("Expected a JSON object."), { status: 400 });
    }
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error("Request body too large."), { status: 413 });
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw Object.assign(new Error("Expected a JSON object."), { status: 400 });
  }
}

export function createBakeryApi({ auditLog, clock = () => Date.now() }) {
  const sessions = new Map();

  function getSession(req, res) {
    const now = clock();
    for (const [id, s] of sessions) if (now - s.lastSeen > SESSION_IDLE_MS) sessions.delete(id);
    const incoming = parseCookies(req.headers.cookie)[COOKIE];
    let id = incoming;
    let session = id ? sessions.get(id) : null;
    if (session && now - session.lastSeen <= SESSION_IDLE_MS) {
      session.lastSeen = now;
      return session;
    }
    if (sessions.size >= MAX_SESSIONS) throw Object.assign(new Error("Session capacity reached."), { status: 503 });
    id = randomBytes(32).toString("base64url");
    const store = new StateStore();
    const service = new BakeryService(store);
    const actions = new Map(createSiteActions(service).map((a) => [a.name, a]));
    session = { id, store, service, actions, proposals: new Map(), lastSeen: now };
    sessions.set(id, session);
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    res.setHeader("Set-Cookie", `${COOKIE}=${id}; Path=/; HttpOnly; SameSite=Strict${secure}`);
    return session;
  }

  const send = (res, status, value) => {
    if (res.writableEnded) return;
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Cross-Origin-Opener-Policy": "same-origin",
    });
    res.end(JSON.stringify(value));
  };

  function checkOrigin(req) {
    const origin = req.headers.origin;
    const expected = process.env.PUBLIC_ORIGIN
      ? new URL(process.env.PUBLIC_ORIGIN).origin
      : process.env.RENDER_EXTERNAL_HOSTNAME
        ? new URL(`https://${process.env.RENDER_EXTERNAL_HOSTNAME}`).origin
        : `${req.headers["x-forwarded-proto"] ?? "http"}://${req.headers.host ?? "127.0.0.1"}`;
    if (!origin || origin !== expected) return false;
    const fetchSite = req.headers["sec-fetch-site"];
    return !fetchSite || fetchSite === "same-origin" || fetchSite === "none";
  }

  function validateAction(session, action, args) {
    if (!WRITE_ACTIONS.has(action)) return { ok: false, code: "ACTION_NOT_ALLOWED" };
    const definition = session.actions.get(action);
    if (!definition) return { ok: false, code: "ACTION_NOT_FOUND" };
    const errors = validate(definition.inputSchema, args);
    return errors.length ? { ok: false, code: "INVALID_ARGUMENTS" } : { ok: true, definition };
  }

  async function record(session, action, channel, outcome, stateVersion, durationMs, reasonCode) {
    await auditLog.record({ sessionId: session.id, action, channel, outcome, stateVersion, durationMs, reasonCode });
  }

  async function commit(session, definition, args, channel, expectedVersion) {
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion !== session.service.version) {
      await record(session, definition.name, channel, "refused", session.service.version, 0, "STALE_STATE");
      return { status: 409, body: { ok: false, code: "STALE_STATE", error: "The bakery state changed. Refresh it and try again." } };
    }
    const before = session.store.createMemento();
    const orderSeqBefore = session.service.orderSeq;
    const started = clock();
    const result = await definition.execute(args);
    const duration = clock() - started;
    const accepted = result?.ok === true;
    try {
      await record(session, definition.name, channel, accepted ? "accepted" : "refused", session.service.version, duration, accepted ? undefined : "BUSINESS_RULE");
    } catch {
      if (accepted) {
        before.restoreInto(session.store);
        session.service.orderSeq = orderSeqBefore;
      }
      return { status: 503, body: { ok: false, code: "AUDIT_UNAVAILABLE", error: "The action was not committed because its audit record could not be saved." } };
    }
    return {
      status: accepted ? 200 : 422,
      body: { ok: accepted, result, state: session.service.agentState({ scope: "all" }) },
    };
  }

  return async function handleBakeryApi(req, res, url) {
    const pathname = url.pathname === "/api/index" && url.searchParams.has("route")
      ? `/api/${url.searchParams.get("route")}`
      : url.pathname;
    if (!pathname.startsWith("/api/")) return false;
    if (req.method !== "GET" && req.method !== "POST") {
      send(res, 405, { ok: false, error: "Method not allowed." });
      return true;
    }
    if (req.method === "POST" && !checkOrigin(req)) {
      send(res, 403, { ok: false, code: "ORIGIN_DENIED", error: "This request must come from the bakery site." });
      return true;
    }

    try {
      if (pathname === "/api/healthz" && req.method === "GET") {
        send(res, 200, { ok: true, service: "lumen-lane-bakery" });
        return true;
      }
      const session = getSession(req, res);
      if (pathname === "/api/bakery/state" && req.method === "GET") {
        const scope = url.searchParams.get("scope") ?? "all";
        if (!["all", "menu", "cart", "shop", "checkout"].includes(scope)) {
          send(res, 400, { ok: false, code: "INVALID_SCOPE", error: "Unknown bakery data scope." });
          return true;
        }
        const readAction = session.actions.get("get_bakery_info");
        const dietary = url.searchParams.getAll("dietary");
        const category = url.searchParams.get("category") || undefined;
        if (validate(readAction.inputSchema, { scope, dietary, ...(category ? { category } : {}) }).length) {
          send(res, 400, { ok: false, code: "INVALID_FILTER", error: "The requested bakery data filter is invalid." });
          return true;
        }
        const state = session.service.agentState({ scope, dietary, category });
        send(res, 200, { ok: true, version: session.service.version, state });
        return true;
      }

      if (pathname === "/api/bakery/preview" && req.method === "POST") {
        const body = await readBody(req);
        const checked = validateAction(session, body.action, body.args);
        if (!checked.ok) {
          send(res, 400, { ok: false, code: checked.code, error: "The requested bakery action is invalid." });
          return true;
        }
        const preview = await checked.definition.preview?.(body.args);
        if (!preview || preview.ok === false) {
          send(res, 422, { ok: false, code: "ACTION_REFUSED", error: preview?.reason ?? "This action cannot be reviewed." });
          return true;
        }
        if (body.action === "place_demo_order" && body.args.expected_version !== session.service.version) {
          send(res, 409, { ok: false, code: "STALE_STATE", error: "The bakery state changed. Refresh it and review the order again." });
          return true;
        }
        const now = clock();
        for (const [key, proposal] of session.proposals) if (proposal.expiresAt <= now) session.proposals.delete(key);
        while (session.proposals.size >= 20) session.proposals.delete(session.proposals.keys().next().value);
        const proposalId = randomBytes(32).toString("base64url");
        session.proposals.set(proposalId, {
          action: body.action,
          args: structuredClone(body.args),
          stateVersion: session.service.version,
          expiresAt: now + PROPOSAL_TTL_MS,
        });
        send(res, 200, { ok: true, proposal_id: proposalId, preview: { ...preview, state_version: session.service.version } });
        return true;
      }

      if (pathname === "/api/bakery/commit" && req.method === "POST") {
        const body = await readBody(req);
        const proposal = typeof body.proposal_id === "string" ? session.proposals.get(body.proposal_id) : null;
        if (!proposal || proposal.expiresAt <= clock()) {
          if (typeof body.proposal_id === "string") session.proposals.delete(body.proposal_id);
          send(res, 409, { ok: false, code: "PROPOSAL_EXPIRED", error: "The reviewed action expired. Please review it again." });
          return true;
        }
        session.proposals.delete(body.proposal_id); // one use, even when stale/refused
        const definition = session.actions.get(proposal.action);
        const result = await commit(session, definition, proposal.args, "assistant_proposal", proposal.stateVersion);
        send(res, result.status, result.body);
        return true;
      }

      if (pathname === "/api/bakery/action" && req.method === "POST") {
        const body = await readBody(req);
        const checked = validateAction(session, body.action, body.args);
        if (!checked.ok) {
          send(res, 400, { ok: false, code: checked.code, error: "The requested bakery action is invalid." });
          return true;
        }
        const channel = body.action === "place_demo_order" ? "checkout_form" : "site_control";
        const result = await commit(session, checked.definition, body.args, channel, body.expected_version);
        send(res, result.status, result.body);
        return true;
      }

      send(res, 404, { ok: false, error: "Not found." });
      return true;
    } catch (error) {
      send(res, error.status ?? 500, {
        ok: false,
        code: error.status ? "INVALID_REQUEST" : "SERVER_ERROR",
        error: error.status ? error.message : "The bakery server could not complete this request.",
      });
      return true;
    }
  };
}

# Local Run and Hackathon Deployment

## Local

```powershell
npm start
```

Bakery: http://127.0.0.1:8080/ · Peer: http://127.0.0.1:8081/. Change ports with `SITE_PORT` / `PEER_PORT` — but the
published network and manifest reference `http://127.0.0.1:8081`, so if you move the peer, update
`agents/lumen_lane_bakery.source.json` (tool URL and `link_labels`), `site/agent-manifest.json` (`allowed_peers`) and
`site/links.json`, then run `npm run build && npm run validate`.

The site must be served over HTTP(S); opening `index.html` from disk cannot load ES modules (the launcher says so).
The included Node host also provides the same-origin `/api/bakery/*` endpoints required for session state and writes.
Keep `data/audit/` on a persistent local volume; it is outside both web roots and is not publicly served.

## Hackathon host (Node)

The page assets are static, but cart/order writes and the persistent audit trail use the included Node API. Use a
small VM/container or platform that supports a long-running Node process and a persistent writable volume. The bakery
UI/API share one origin; the peer site uses a second port/origin.

Example behind a TLS-terminating reverse proxy:

```powershell
$env:NODE_ENV = "production"
$env:HOST = "0.0.0.0"
$env:PUBLIC_ORIGIN = "https://bakery.example.org"
$env:AUDIT_LOG_DIR = "D:\app-data\lumen-lane-audit"
$env:AUDIT_RETENTION_DAYS = "90"
npm start
```

1. **Use HTTPS** at the public proxy for both sites (NFR-SEC-009, spec §3.3). Forward requests to the Node host and
   preserve the public `Host` header; set `PUBLIC_ORIGIN` to the exact bakery origin. The server sets `Secure` on its
   session cookie when `NODE_ENV=production`.
2. Replace every `http://127.0.0.1:8081` with the peer's HTTPS origin (see above), rebuild, validate. The current
   CSP also needs the peer origin in `EXTRA_CONNECT_SRC`.
3. Preserve the security headers emitted by `server.mjs` (CSP, nosniff, no-referrer, frame-ancestors none). Set
   `EXTRA_CONNECT_SRC` to include the peer origin and any provider you allow. Do not cache `/api/*` responses.
4. Mount the audit directory on persistent storage with access limited to the app operator. Do not mount it under
   `site/` or `peer/`, and do not expose it through the reverse proxy. Backups must follow the same access controls
   and 90-day deletion policy. See [AUDIT_LOG.md](AUDIT_LOG.md).
5. This is still a hackathon MVP, not a production transaction service: it uses in-memory sessions/cart/orders,
   anonymous visitors, one Node process and a local JSONL log. Do not run multiple replicas against the same file.
   A public service needs identity controls if identity is required, durable database transactions, multi-process
   coordination, monitored backups, log integrity controls and a security review.
6. Run the full gate before each deploy: `npm run check` (build, validate, tests, eval:mock), and `npm run eval:openai`
   when instructions, tools or the model change (NFR-MAI-004).

Static-only hosting is not compatible with cart/order writes or the server-owned audit trail.

## Discovery (FR-DIS-001..004)

Stable public URLs: `/agent-manifest.json`, `/lumen_lane_bakery.network.json`, `/links.json`, `/agent-mcp.json`.
Every page links the manifest with `<link rel="agent-manifest">`. The manifest's `directory` block carries listing
metadata. Registration with a registry such as NANDA Index is optional; registry presence is **not** treated as proof
of authorization — the runtime only trusts its own `allowed_peers` policy and visitor consent.

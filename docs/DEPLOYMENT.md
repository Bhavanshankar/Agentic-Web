# Local and hosted deployment

The project has two ways to run the same bakery UI and API: the built-in Node host for local development and Render, and a Vercel static build plus serverless API function. The bakery peer's public URL is generated during the build; set `PEER_ORIGIN` or `PEER_HOST` to change it.

## Run locally

Requirements: Node.js 20 or newer. No packages need to be installed.

```powershell
npm start
```

Open the bakery at <http://127.0.0.1:8080/> and the Riverbend peer at <http://127.0.0.1:8081/>. The command runs both origins, the same-origin `/api/bakery/*` API, and a local append-only audit file under `data/audit/`. Opening `site/index.html` directly from disk does not work because the browser needs HTTP(S) to load modules and call the API.

If you change the peer port or URL, set the peer URL before building so the public manifest, links, and agent network use the same address:

```powershell
$env:PEER_ORIGIN = "http://127.0.0.1:8082"
npm run build
npm start
```

The normal defaults remain ports 8080 and 8081. `SITE_PORT`, `PEER_PORT`, and `HOST` can also be set for local runs.

## Deploy to Render

The repository includes [`render.yaml`](../render.yaml), which creates two services from this folder:

- `lumen-lane-bakery`: the Node bakery and API, bound to Render's public port. A 1 GB persistent disk stores audit metadata.
- `riverbend-events`: the peer site on its own HTTPS static-site origin, with public-artifact CORS headers. Render passes its public URL to the bakery build, which generates matching peer links and CSP settings.

In Render, create a Blueprint from the Git repository containing `package.json` and `render.yaml`, review the two services, then deploy. The bakery service exposes `/api/healthz` as its health check. The bakery uses a paid Starter web service because Render persistent disks require a paid service; the peer is a static site served through Render's CDN. You can remove the disk and use an ephemeral audit directory if you need a no-cost backend, but then audit records will not survive deploys or restarts.

For a manual Render web-service setup, set `SERVICE_ROLE=bakery`, `HOST=0.0.0.0`, `PEER_ORIGIN` to the peer static site's full HTTPS URL, and `AUDIT_LOG_DIR=/var/data/audit`; attach a disk mounted at `/var/data`. The service reads Render's `PORT`. The peer static site publishes the `peer/` folder with CORS headers for public artifacts.

## Deploy to Vercel

The root [`vercel.json`](../vercel.json) builds the static site from `site/`; `api/index.js` serves the bakery operations through one Node function. The browser calls the single `/api/index?route=...` endpoint so those operations share the function's warm runtime. The build copies the peer site to `/peer/`; production uses Vercel's stable production URL and previews use the deployment URL, so the one Vercel project includes both frontends and the API.

1. Import the Git repository into Vercel with the project root set to the folder containing `package.json` and `vercel.json`.
2. Keep the included build command (`npm run build`) and output directory (`site`). Set the project Node.js version to 20 or newer if Vercel does not detect it from `package.json`.
3. Deploy, then check `/`, `/peer/`, and `/api/index?route=healthz` on the deployment URL.

Vercel Functions have serverless lifecycles. The API's anonymous carts and demo orders are held in function memory, and its audit file defaults to `/tmp`; cold starts, concurrent function instances, or redeploys can reset or split session state, and the audit file is not durable. This is suitable for a demo but not durable order handling. Use the Render setup when you need one stable in-memory session process and a persistent audit disk. Neither deployment takes real payment or creates real fulfillment orders.

## Security and operational limits

- Serve public sites over HTTPS. The Node host sets the `Secure` session-cookie flag in production and derives the bakery origin from the forwarded request protocol and host. Set `PUBLIC_ORIGIN` to the exact public bakery origin for custom domains or if a proxy does not preserve those headers.
- Keep `/api/*` responses uncacheable. The Vercel configuration and API responses set `Cache-Control: no-store`.
- The app is an MVP with anonymous in-memory sessions/cart/orders, not an order processing system. Render should stay at one bakery instance; the local JSONL file is for audit metadata only. There are no real payments, accounts, fulfillment or durable orders.
- Do not place the audit directory under `site/` or `peer/`. Keep its disk private and retain backups and deletion controls consistent with [AUDIT_LOG.md](AUDIT_LOG.md).
- Run `npm run build` and `npm run validate` before deploying. `npm run check` runs the full project gate, including automated tests and the mock eval.

## Public discovery artifacts

The stable bakery URLs are `/agent-manifest.json`, `/lumen_lane_bakery.network.json`, `/links.json`, and `/agent-mcp.json`. The peer publishes its manifest and network beneath its service root (or `/peer/` on Vercel). Public artifacts have CORS headers; private action modules and API endpoints do not.

See [Render web services](https://render.com/docs/web-services), [Render Blueprints](https://render.com/docs/blueprint-spec), [Vercel Functions](https://vercel.com/docs/functions/quickstart), and [Vercel project configuration](https://vercel.com/docs/project-configuration/vercel-json) for platform settings.

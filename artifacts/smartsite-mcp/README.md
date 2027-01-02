# Smart Site MCP (`artifacts/smartsite-mcp`)

Product MCP for Smart Site (OPS-16 P-87). Public hostname: `https://mcp.smartsite.cloud`.

Streamable HTTP MCP at `POST /mcp` with OAuth 2.1 bearer (WorkOS AuthKit). No public catalog: unauthenticated calls receive **401**.

## Endpoints

| Route | Purpose |
|---|---|
| `POST /mcp` | Streamable HTTP MCP (OAuth bearer required) |
| `GET /health` | Liveness JSON (`status`, `service`, `authConfigured`, `cortexConfigured`) |
| `GET /llms.txt` | Agent discovery — lists exactly eight Smart Site tools |
| `GET /.well-known/oauth-protected-resource` | MCP OAuth resource metadata |
| `GET /.well-known/oauth-authorization-server` | Proxies AuthKit authorization-server metadata |

## Tools (eight)

| Tool | Status | Backend |
|---|---|---|
| `find_parcel` | live | `GET /api/brokerage/v1/place/situs-search` |
| `get_smart_site` | live | `POST /api/property-explorer/v1/research/brief` |
| `list_my_properties` | live | Summary list only (no snapshot/chat); sourced from saved-properties |
| `export_instrument` | **not_ready** | P-87 blocked — no parcel export endpoint |
| `ask_the_map` | live | `POST /api/brokerage/v1/research/chat` |

Core tools call **cortex-api** with `SERVICE_API_KEY` only (A-039: no engine-api, no hauska-mcp-server).

## Card host (`SMARTSITE_CARD_HOST=1`)

The property card as its own page, for a public link and for a Naevus envelope. Off by default. Needs the built card (`build:card-v2`), and for share keys the table in `lib/db/drizzle/0122_pe_card_share_keys.sql`.

| Route | What it serves |
|---|---|
| `GET /card/p/<parcelId>` | The public card: map, lot, public facts, bare 3D terrain. No study. Channel `public`. |
| `GET /card/k/<key>` | A shared link: the same card as the parcel page (`?in=page`): lot bar, studies ask to sign in, Share gives this same link (so studies stay), plus a "See what you can build here" button. A key that carries the flood study opens Flood as ready: its water on the map and 3D, and "Download PDF". Channel `public`; with `?frame=envelope`, `envelope`: view only (no lot bar, share, sign-in or buttons). The envelope sets this flag. |
| `GET /card/k/<key>/report/flood.pdf` | The flood study's PDF, for a live key that carries the study. No sign-in, no charge; a revoked key answers 410. |
| same URLs + `?format=text` (or `Accept: text/plain`) | A facts summary. At most 8192 bytes, stated in `X-Max-Bytes`; longer text is cut at a line end. Use `?format=text`: the edge cache ignores `Vary: Accept`, so only that URL is shared-cached. |
| `POST <page URL>/call` | The page's own `tools/call`. `site_model` for that page's parcel only, and `flood_map` on a key that carries the study; everything else is 403. |

- Only Texas parcel ids. Facts come from the public parcel page on `smartsite.cloud` (`SMARTSITE_PUBLIC_SITE_URL` overrides), so its display rights apply; setbacks are left off.
- `SS_PERMIT_PLANS_URL` (https): when set, the public lot card (`/card/p?in=page`) and shared links show "Get permit-ready plans", opening it in a new tab. Unset: hidden. Never in an envelope or an AI app. `{medium}` (`lot_view` or `share_link`), `{parcel}` and `{address}` are filled in, URL-encoded; with no address, the param that is only `{address}` is left out. The deploy workflow sets it.
- `SS_CARD_FRAME_ANCESTORS` (space-separated https origins; `https://*.host` allowed): who may frame the card. Replaces the default (Naevus, smartsite.cloud, centexblueprint.net); anything else in the value is dropped. Every ancestor is checked, so a site that frames `smartsite.cloud/look` must be on it.
- No sign-in, no cookies, nothing that charges. `Content-Security-Policy: frame-ancestors` (the list above), `X-Content-Type-Options: nosniff`. Keyed pages are `no-store`, so a revoked key (410) stops at once.
- `?frame=envelope` (on `/card/p` or `/card/k`): channel `envelope`, view only (never the parcel page's lot bar), and **no** `frame-ancestors`. The Naevus envelope page is sandboxed without `allow-same-origin`, so its origin is opaque and no `frame-ancestors` value can match it. Ruled by Nick 12-27.
- Framed, the page posts `{type:"smartsite:card-height", height}` (whole CSS px, the content height with the map at its normal size) to its parent with `"*"`, on load, on resize and when the content changes. Identify it by `event.source`. A frame left shorter than that keeps a smaller map and the lot bar on top and scrolls the rest.
- The page works in `<iframe sandbox="allow-scripts">`. Add `allow="clipboard-write"` for the Copy link button to copy; without it the link is shown to copy by hand.
- Share keys: `create_card_link`, `list_card_links`, `revoke_card_link` (signed in, on `/mcp`). Only the key's SHA-256 is stored; the link is shown once. A study key shows the engine's current study for that parcel.
- A bare terrain model that is not built yet is built on request, at most 10 builds a minute per instance.

## Web app assertion (`X-Smartsite-Web-Assertion`)

A second way into `POST /mcp`, for the Smart Site web app's **server** only (hauska-map's property card proxy). Never mint one in a browser.

**Disabled until `SMARTSITE_WEB_ASSERTION_SECRET` is set** (at least 32 bytes; surrounding whitespace is trimmed). Unset or shorter, the header is ignored and the request gets the usual AuthKit answer.

Send the token in `X-Smartsite-Web-Assertion` with **no** `Authorization` header (both together are refused). HS256 only. All claims are required:

| Claim | Value |
|---|---|
| `iss` | `smartsite-web` |
| `aud` | `smartsite-mcp` (a string) |
| `sub` | the Smart Site user id, `users.id` (the id a `pe_session` resolves to, and the one sent to cortex as `X-PE-User-Id`) |
| `iat` | now, in seconds |
| `exp` | at most 300 s after `iat` (30 s clock skew allowed) |
| `jti` | unique per request; a second use is refused |
| `purpose` | `web-card` |

Minting one (in the proxy):

```js
import { randomUUID } from "node:crypto";
import { SignJWT } from "jose";

const secret = new TextEncoder().encode(process.env.SMARTSITE_WEB_ASSERTION_SECRET.trim());

export function mintWebAssertion(userId) {
  return new SignJWT({ purpose: "web-card" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("smartsite-web")
    .setAudience("smartsite-mcp")
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime("60s")
    .setJti(randomUUID())
    .sign(secret);
}

// one assertion per forwarded request
await fetch("https://mcp.smartsite.cloud/mcp", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "X-Smartsite-Web-Assertion": await mintWebAssertion(userId),
  },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "open_property", arguments: { query } } }),
});
```

The proxy must take `userId` from its own checked session, never from the browser's request.

Allowed with an assertion, and nothing else (`403`, JSON-RPC error `-32601`):

- `initialize`, `notifications/initialized`, `tools/list`
- `resources/read` of the card resource, `ui://smartsite/property-v2-<hash>`. The hash changes with the card, so take the URI from `open_property`'s `_meta.ui.resourceUri` in `tools/list`
- `tools/call` of `open_property`, `property_details`, `run_study`, `study_status`, `get_report`, `flood_map`, `site_model`, `terrain_file`, `licensed_item`, `climate_facts`, `keep_plan`, `place_my_plan` (the card's "Place a house", for a host with no AI)

These tools exist only when the property card v2 flag is on. Calls run as that user: same limits and saved properties as in an AI app. On the web, browsing is free and studies are paid: `open_property`, `keep_plan` and `place_my_plan` are never charged, and opening never starts a study. `property_details` and `run_study` charge exactly as in an AI app. They are not recorded as an AI connection. The used-`jti` list is held in memory, so it is per instance.

## Local dev

```bash
pnpm install
export SMARTSITE_MCP_DEV_MODE=true
export SMARTSITE_MCP_DEV_TOKEN="google:dev-subject-1:dev@example.com"
export DATABASE_URL="..."
export CORTEX_API_BASE_URL="https://cortex-api-tds7av26va-uc.a.run.app"
export SERVICE_API_KEY="..."
pnpm --filter @workspace/smartsite-mcp dev
```

Probe:

```bash
curl -s http://localhost:8080/health | jq .
curl -s http://localhost:8080/.well-known/oauth-protected-resource | jq .
curl -s http://localhost:8080/llms.txt
curl -s -X POST http://localhost:8080/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"probe","version":"0"}}}'
# Expect HTTP 401 missing_bearer
```

## Tests

```bash
pnpm --filter @workspace/smartsite-mcp test
```

## Production env (DigitalOcean App Platform)

The full list of keys on the live apps is in [`infra/do/smartsite-mcp.app.yaml`](../../infra/do/smartsite-mcp.app.yaml) (v2test: [`smartsite-mcp-v2test.app.yaml`](../../infra/do/smartsite-mcp-v2test.app.yaml)).

| Variable / secret | Purpose |
|---|---|
| `WORKOS_CLIENT_ID` (secret) | AuthKit OAuth client id; JWT audience verification uses `SMARTSITE_MCP_RESOURCE` |
| `WORKOS_ISSUER` | `https://happy-asteroid-26.authkit.app` |
| `WORKOS_JWKS_URI` | `https://happy-asteroid-26.authkit.app/oauth2/jwks` |
| `SMARTSITE_MCP_RESOURCE` | `https://mcp.smartsite.cloud/mcp` (JWT audience) |
| `SMARTSITE_MCP_PUBLIC_URL` | `https://mcp.smartsite.cloud` (llms.txt + OAuth metadata) |
| `DATABASE_URL` (secret) | Neon cortex-prod (direct endpoint) for `pe_user_identities` join |
| `CORTEX_API_BASE_URL` | Workbench backend URL (cortex-api) |
| `SERVICE_API_KEY` (secret) | Service bearer for cortex property-explorer / brokerage routes |
| `SMARTSITE_WEB_ASSERTION_SECRET` (secret, optional) | Turns on the web app assertion (above); unset = off |
| `SMARTSITE_MCP_REGISTRY_PUBKEY` (optional, public) | Base64 Ed25519 **public** key served at `/.well-known/mcp-registry-auth` as `v=MCPv1; k=ed25519; p=<key>` (the official MCP Registry's HTTP domain proof; comma-separated while rotating). Unset or not a 32-byte public key = 404. See "MCP Registry" below |
| `PORT` | Not set on the live app; the service listens on `8080` |

Operator-owed before live Connect: WorkOS AuthKit project with CIMD, Google + Microsoft on AS, DNS `mcp.smartsite.cloud` → the App Platform app.

## MCP Registry

`server.json` in this folder is the one listing for the official MCP Registry: `cloud.smartsite.mcp/smart-site`, a streamable-http remote at `https://mcp.smartsite.cloud/mcp`, at `SERVER_VERSION`. `tests/mcp-registry.test.ts` holds its version, title, website, icons and remote equal to what the server reports, and fails on a second `server.json`. When `SERVER_VERSION` changes, change `server.json` with it and publish again.

Domain proof is HTTP on `mcp.smartsite.cloud` (no DNS step). It grants `cloud.smartsite.mcp/*` only, no subdomains. The private key is in 1Password (`infra-deploy`, "MCP Registry signing key smartsite", field `value`, 32-byte seed in hex); it never goes in the repo or on the server. Publishing needs Nick's yes.

```sh
# 1. The deployed app serves the public key (SMARTSITE_MCP_REGISTRY_PUBKEY), then:
curl -i https://mcp.smartsite.cloud/.well-known/mcp-registry-auth   # 200, text/plain, v=MCPv1; k=ed25519; p=...
# 2. mcp-publisher from github.com/modelcontextprotocol/registry/releases (check the checksum). Key via env, never argv:
MCP_PRIVATE_KEY="$(op read 'op://infra-deploy/MCP Registry signing key smartsite/value')" \
  mcp-publisher login http --domain mcp.smartsite.cloud
mcp-publisher publish artifacts/smartsite-mcp/server.json && mcp-publisher logout
# 3. Check
curl "https://registry.modelcontextprotocol.io/v0/servers?search=cloud.smartsite.mcp"
```

## Deploy

DigitalOcean App Platform app **`smartsite-mcp`** (not cortex-api), deployed from a registry image by digest.

1. Run [`.github/workflows/do-image.yml`](../../.github/workflows/do-image.yml) (`workflow_dispatch`, service `smartsite-mcp`). It pushes the image to the `hauska` registry and reports the digest. A push to `main` builds and deploys nothing.
2. The deploy seat sets that digest on the app, v2test first.
3. Check `GET /health` and read `status` in the body; the route answers 200 even when degraded.

Docker build from monorepo root:

```bash
docker build -f artifacts/smartsite-mcp/Dockerfile .
```

WDLL: `_inbox/2026-08-26_smartsite_ai_connector_WDLL.md` items 9–17.

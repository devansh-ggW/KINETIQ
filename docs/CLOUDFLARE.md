# Cloudflare deployment: website + remote MCP

## Architecture

The existing `kinetiq-mcp` Worker serves both products on the existing hostname:

- `https://kinetiq.dewify.shop/` — existing static website.
- `https://kinetiq.dewify.shop/mcp` — authenticated remote MCP endpoint.
- `https://kinetiq.dewify.shop/healthz` — unauthenticated health check.

The Worker runs first only for `/mcp*` and `/healthz`. All other requests are served through the `ASSETS` binding from `website/site`, including the site's single-page-app fallback. No DNS change or second Worker hostname is required.

## One-time secret setup

The hosted MCP endpoint deliberately fails closed until a valid secret is set.

1. From the repository root, generate a strong token locally:

   ```sh
   npm run auth:generate
   ```

2. Store the generated value as a Cloudflare Worker secret for the existing `kinetiq-mcp` Worker. With Wrangler:

   ```sh
   npx wrangler secret put KINETIQ_AUTH_TOKEN
   ```

   Paste the token when Wrangler prompts. Do not commit it, add it to `wrangler.jsonc`, place it in frontend code, or paste it into chat.

   If using the Cloudflare dashboard, open the existing Worker, go to **Settings → Variables and Secrets**, add `KINETIQ_AUTH_TOKEN` as a **Secret**, and save.

3. Merge the reviewed pull request into the production branch configured under **Cloudflare Dashboard → Workers & Pages → kinetiq-mcp → Settings → Build → Branch control** (usually `main`). Do not merge while the Cloudflare preview build is failed or has not deployed. With Workers Builds Git integration, a push to that production branch automatically runs the configured build and deploy commands. Do not run `npx wrangler deploy` manually when this automatic deployment is active.

   Commits on non-production branches do not update the production hostname. They create or update a preview only when Preview Builds are enabled. Check that branch's preview build result before merging.

   Ensure the `KINETIQ_AUTH_TOKEN` secret is configured on the production Worker before the production deployment. If it is missing, the website remains served, but `/mcp` deliberately returns `503 server_not_configured` until the secret is added.

## Optional limits

The Worker defaults to a 1 MiB request-body limit and a 30-second tool timeout. Optional Worker variables can override these values:

- `KINETIQ_MAX_BODY_BYTES`: integer from 1,024 through 16,777,216.
- `KINETIQ_TOOL_TIMEOUT_MS`: integer from 1 through 600,000.
- `KINETIQ_ALLOWED_ORIGINS`: comma-separated list of exact origins (scheme + host + optional port, no path) that may send requests with an `Origin` header. Same-origin requests are always allowed; absent `Origin` headers are allowed for native clients. Unlisted origins are rejected. This is server-side origin validation only, not CORS: the Worker does not handle browser preflight requests or emit CORS response headers, so cross-origin browser clients are not supported yet.

Invalid values cause the MCP endpoint to return `503 server_not_configured`; they never disable authentication.

## Smoke checks

After deployment:

1. Open `https://kinetiq.dewify.shop/`; the website should look and behave as before.
2. Open `https://kinetiq.dewify.shop/healthz`; it should return `{"status":"ok"}`.
3. Send an authenticated MCP request to `https://kinetiq.dewify.shop/mcp` with:
   - `Authorization: Bearer <your secret>`
   - `Content-Type: application/json`
   - `Accept: application/json, text/event-stream`

The Worker rejects missing/invalid tokens, origins that are neither same-origin nor explicitly allowlisted, non-JSON content, unsupported Accept headers, oversized bodies and unsupported MCP paths.

## Current limitations

- The hosted endpoint currently uses one shared bearer secret. It is suitable for controlled owner/testing access, not public multi-user SaaS authentication. It is not Google sign-in or OAuth.
- The Worker exposes the existing core connection diagnostic and skill-catalogue tools. It does not yet bridge to a local PC, Roblox Studio, Unity, Unreal or another developer machine.
- The transport currently responds with JSON. GET-based SSE streams, subscriptions, pagination and OAuth authorization flows are not implemented.
- A successful deployment does not prove the domain's secret exists. Check the authenticated MCP smoke test as well as the public health endpoint.

# Independent MCP client verification

The Phase 2 gateway verification uses the official MCP TypeScript v2 client. Phase 3 extends the same test to prove that requests carry valid authentication. Phase 4 extends it again to verify skill discovery and use.

## Run the official SDK smoke test

1. Use Node.js 22.18 or newer.
2. Install development dependencies with `npm ci`.
3. Generate a token with `npm run auth:generate` and set it as `KINETIQ_AUTH_TOKEN` for both processes.
4. Start KINETIQ with `npm start`.
5. In a second terminal, run `npm run test:interop` with the same token in its environment.

The script connects through Streamable HTTP, verifies modern protocol negotiation, lists tools, invokes `kinetiq_ping`, reads the server-info resource, retrieves the connection-test prompt, lists and searches skills, retrieves a complete skill, and checks skill compatibility. It exits non-zero on any failed assertion.

## Authentication-specific checks

The automated HTTP suite verifies:

- KINETIQ refuses to start without a 32-character token.
- Missing, malformed and incorrect `Authorization` headers receive HTTP 401.
- Unauthorized requests are rejected before malformed request bodies are parsed.
- A valid bearer token allows MCP protocol operations.
- `/healthz` remains readable without a token and returns no sensitive configuration.
- The verifier compares fixed-size SHA-256 digests with `timingSafeEqual`.

## Skill verification coverage

The official client smoke script invokes:

- `kinetiq_skills_list` to discover the bundled skill IDs.
- `kinetiq_skills_search` to find a skill by metadata terms.
- `kinetiq_skill_get` to retrieve the full instruction body.
- `kinetiq_skill_check_compatibility` with an explicit Roblox platform, task category and tool inventory.

List/search results should not contain the full `instructions` field. Skill retrieval must return it.

## CI verification

The GitHub Actions workflow runs unit tests, type checking, starts the server with a CI-only token, and runs the official SDK client with that same token.

## Important security boundary

The current mechanism is static bearer-token authentication. It is not an OAuth 2.1 authorization server and does not implement Protected Resource Metadata, authorization-server discovery, PKCE sign-in, consent, or refresh-token rotation. `/healthz` remains unauthenticated and returns only process health. Direct host binding remains restricted to loopback and TLS is not implemented. Do not deploy this listener publicly.

## Protocol references

- [MCP Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)
- [Official TypeScript SDK client connection guide](https://ts.sdk.modelcontextprotocol.io/v2/clients/connect.html)
- [Official TypeScript SDK request header options](https://ts.sdk.modelcontextprotocol.io/v2/migration/upgrade-to-v2)
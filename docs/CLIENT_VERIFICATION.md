# Independent MCP client verification

The Phase 2 gateway verification uses the official MCP TypeScript v2 client. Phase 3 extends the same test to prove that requests carry valid authentication.

## Run the official SDK smoke test

1. Use Node.js 22.18 or newer.
2. Install development dependencies with `npm install`.
3. Generate a token with `npm run auth:generate` and place it in `KINETIQ_AUTH_TOKEN` in the environment for both processes.
4. Start KINETIQ with `npm start`.
5. In another terminal run `npm run test:interop` with the same token in its environment.

The script connects through Streamable HTTP, verifies modern protocol negotiation, lists tools, invokes `kinetiq_ping`, lists and reads the server-info resource, and lists and retrieves the connection-test prompt. A missing token or failed assertion exits non-zero.

## Authentication-specific checks

The automated HTTP suite verifies:

- KINETIQ refuses to start without a 32-character token.
- Missing, malformed and incorrect `Authorization` headers receive HTTP 401.
- Unauthorized requests are rejected before malformed request bodies are parsed.
- A valid bearer token allows MCP protocol operations.
- `/healthz` remains readable without a token and returns no sensitive configuration.
- The verifier compares fixed-size SHA-256 digests with `timingSafeEqual`.

The GitHub Actions workflow runs unit tests, type checking, starts the server with a CI-only token, and runs the official SDK client with that same token.

## Important scope boundary

The current mechanism is static bearer-token authentication. It is not an OAuth 2.1 authorization server and does not implement Protected Resource Metadata, authorization-server discovery, PKCE sign-in, consent, or refresh-token rotation. Direct host binding remains restricted to loopback and TLS is not implemented. Do not deploy this listener publicly.

## Protocol references

- [MCP Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)
- [Official TypeScript SDK client connection guide](https://ts.sdk.modelcontextprotocol.io/v2/clients/connect.html)
- [Official TypeScript SDK request header options](https://ts.sdk.modelcontextprotocol.io/v2/migration/upgrade-to-v2)

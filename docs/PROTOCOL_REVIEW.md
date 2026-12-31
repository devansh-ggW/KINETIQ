# MCP protocol review

Review date: 2026-12-31  
Target revision: MCP `2026-07-28`

## Result

The current gateway implements the JSON-response path of Streamable HTTP and the core tools/resources/prompts primitives. Local protocol tests and a live HTTP smoke test pass in the available environment. Phase 2 is **not complete** because a compatible third-party client has not been run against this server.

## Confirmed implementation points

- Modern requests carry `io.modelcontextprotocol/protocolVersion` and `io.modelcontextprotocol/clientCapabilities` in `params._meta`.
- Streamable HTTP request metadata is mirrored and checked in `MCP-Protocol-Version`, `Mcp-Method`, and operation-specific `Mcp-Name` headers.
- `server/discover` reports supported versions and capabilities.
- Modern ordinary results include `resultType: "complete"` and cacheable results include `ttlMs` and `cacheScope`.
- The server is stateless and does not issue protocol sessions.
- Legacy initialize-based requests are retained for the supported older versions.
- The HTTP server validates the request host and Origin and is restricted to loopback until authentication exists.

## Changes made during review

- Validate that incoming `Accept` includes both `application/json` and `text/event-stream` with a positive quality value, as required for Streamable HTTP clients.
- Parse the request media type instead of accepting any content type whose string merely starts with `application/json`.
- Add regression assertions for missing/disabled Accept media types and misleading content types.

## Remaining compatibility gaps / decisions

1. **Third-party client test:** not performed. A hand-written test client is not evidence of interoperability with a maintained MCP client.
2. **Official TypeScript SDK:** the official v2 packages implement the `2026-07-28` revision. The SDK should be evaluated for adoption before KINETIQ expands the custom protocol surface. Package installation could not be completed in this environment because npm registry access timed out; no unverified dependency was added.
3. **SSE response path:** the gateway currently returns ordinary JSON responses only. This is sufficient for the currently implemented synchronous operations, but request-scoped notifications and long-running streamed workflows are not implemented.
4. **Subscriptions:** `subscriptions/listen` is not implemented or advertised.
5. **Authentication:** intentionally absent; configuration only permits loopback binding. Do not expose this server to a network until Phase 3 is implemented and tested.

## Validation performed

- `node --experimental-strip-types --test test/core.test.ts test/mcp.test.ts` — 10/10 tests passed on Node 22.16.0.
- `tsc -p .` — passed using the environment's TypeScript 5.8.3 and locally available Node type definitions. This is a compatibility check, not the repository's pinned TypeScript 6.0.3 toolchain.
- Live server smoke test — `/healthz` returned HTTP 200; modern `server/discover` returned HTTP 200 and a complete result; a request omitting the required Accept media type returned HTTP 406.
- `npm test` without the experimental type-stripping flag could not run on Node 22.16.0. The repository requires Node >=22.18.0, so this is an environment-version mismatch rather than a confirmed project failure.
- `npm run typecheck` initially could not resolve `@types/node` because dependencies were not installed. The separate `tsc -p .` check above succeeded after using a preinstalled Node type definition package.

## Official references

- Specification: https://modelcontextprotocol.io/specification/2026-07-28
- Streamable HTTP: https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http
- Versioning: https://modelcontextprotocol.io/docs/2026-07-28/learn/versioning
- Key changes: https://modelcontextprotocol.io/specification/2026-07-28/changelog
- Official TypeScript SDK: https://github.com/modelcontextprotocol/typescript-sdk

## Phase 2 independent-client test added — 2026-12-31

A repeatable test now lives at `scripts/mcp-sdk-smoke.mjs`, with `npm run test:interop` as its entry point. It uses the official `@modelcontextprotocol/client` v2 package (pinned to 2.6.0) and `versionNegotiation: { mode: 'auto' }`, which is necessary because the SDK defaults to legacy `initialize` mode. It checks modern protocol discovery, all three core listing surfaces, tool invocation, resource reading, and prompt retrieval.

The script was syntax-checked. The local regression suite passed 10/10 with Node 22.16.0 type stripping enabled, a live HTTP smoke test passed, and a compatibility typecheck passed with global TypeScript 5.8.3 plus available Node declarations 25.1.0. The official SDK script itself could not be executed here because npm registry access timed out and Node 22.16.0 is below KINETIQ's declared Node >=22.18 requirement. Do not treat this as an interop pass. Run the script on a supported development machine and record the output before completing Phase 2.

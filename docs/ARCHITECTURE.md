# Architecture

Modular monolith. Dependencies point inward: `main -> mcp -> core`.

| Module | Role |
|---|---|
| `src/core` | config, errors, logging, input validation, capability registry, state store |
| `src/mcp` | protocol handling and Streamable HTTP transport |
| `src/main.ts` | wiring and startup |
| `src/builtins.ts` | connection test tool, server-info resource and connection-test prompt |
| `scripts/mcp-sdk-smoke.mjs` | independent interoperability check using the official MCP TypeScript client (development only) |

Later phases add modules that register capabilities in the registry; the gateway does not change per feature. Engine-specific code will stay inside adapters.

## Security posture

No authentication until Phase 3, so the server refuses to bind to anything but loopback. Origin is validated to block DNS rebinding. Do not expose the server to a network before authentication is implemented and tested.

## Core interfaces

- `Registry`: `addTool`, `addResource`, `addPrompt`. Duplicate names and unsupported schema keywords throw.
- `Schema`/`validate`: the enforced JSON Schema subset.
- `FileStore<T>`: atomic JSON documents, single process.
- `KinetiqError`: its message is client-safe; other errors are logged and replaced.

## MCP gateway

Stateless Streamable HTTP, one `POST /mcp` endpoint, JSON responses. The gateway supports the modern 2026-07-28 per-request metadata model and legacy 2025-11-25 / 2025-06-18 initialize-based clients. It does not issue protocol sessions. JSON-only replies, no subscriptions and no pagination are current limitations.

The independent compatibility check uses the official MCP TypeScript v2 client with automatic protocol-era negotiation. See [CLIENT_VERIFICATION.md](CLIENT_VERIFICATION.md).

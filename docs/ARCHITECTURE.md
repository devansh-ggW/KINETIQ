# Architecture

Modular monolith. Dependencies point inward: `main -> mcp -> core`.

| Module | Role |
|---|---|
| `src/core` | config, errors, logging, auth verifier, input validation, capability registry, state store |
| `src/mcp` | protocol handling and Streamable HTTP transport; bearer gate before MCP body parsing |
| `src/main.ts` | wiring and startup |
| `src/builtins.ts` | connection test tool, server-info resource and connection-test prompt |
| `scripts/mcp-sdk-smoke.mjs` | independent interoperability check using official MCP TypeScript client (development only) |
| `scripts/generate-auth-token.mjs` | cryptographically random bearer token generation; prints once and does not persist it |

Later phases add modules that register capabilities in the registry; the gateway does not change per feature. Engine-specific code stays inside adapters.

The local Node entrypoint registers `src/orchestration`, backed by `FileStore` under `.kinetiq/tasks` by default. The Worker does not import this module because its runtime has no filesystem-backed persistence. This is a local single-process queue, not shared state or a distributed execution service.

## Security posture

Every `POST /mcp` request requires `Authorization: Bearer <token>`. `KINETIQ_AUTH_TOKEN` is required at startup and must be at least 32 characters. The server-side verifier stores a SHA-256 digest and compares candidate digests using `timingSafeEqual`. The token generator uses Node's cryptographically secure random bytes and does not write the secret to disk. `/healthz` remains unauthenticated and reveals only process health.

The HTTP listener still refuses non-loopback binding. KINETIQ does not terminate TLS. Do not expose this server outside the local machine. This phase supplies static bearer authentication, not OAuth 2.1 authorization-server discovery, PKCE sign-in, refresh-token management, or a hosted identity provider.

## Core interfaces

- `Registry`: `addTool`, `addResource`, `addPrompt`. Duplicate names and unsupported schema keywords throw.
- `Schema`/`validate`: enforced JSON Schema subset.
- `FileStore<T>`: atomic JSON documents, single process.
- `AccessTokenVerifier`: HTTP-layer bearer credential verification seam; current implementation is `StaticBearerTokenVerifier`.
- `KinetiqError`: expected client-safe failure; unexpected errors are logged and replaced.

## MCP gateway

Stateless Streamable HTTP, one `POST /mcp` endpoint, JSON responses. The gateway supports modern 2026-07-28 per-request metadata and legacy 2025-11-25 / 2025-06-18 initialize-based clients. It does not issue protocol sessions. JSON-only replies, no subscriptions and no pagination are current limitations.

The gateway is verified against the official MCP TypeScript v2.6.0 client in GitHub Actions. See [CLIENT_VERIFICATION.md](CLIENT_VERIFICATION.md).

## Studio perception (Phase 8)

`kinetiq_roblox_studio_observe` combines the built-in `get_studio_state` and `get_console_output` read operations when their validated schemas support a call using only `studio_id`. Results are timestamped, size-limited and reported separately; unsupported observations are listed rather than guessed. Screenshot/image observation is not implemented. This tool has no write capability.

## Roblox Studio local adapter (Phase 7)

`src/adapters/roblox-studio.ts` is an opt-in Node-only connector to the official Roblox Studio MCP stdio process. It uses fixed documented install paths for Windows and macOS, lazy-loads the official MCP client only when the local owner explicitly connects, and only registers a fixed read-only allowlist. Tool schemas with unsupported validation features are skipped rather than weakened. Write and execution tools are never registered. The Cloudflare Worker does not import this adapter.

## Owner-allowlisted project checks (Phase 9, partial)

`src/projects/checks.ts` optionally registers local check-list/run tools only when the owner explicitly configures `KINETIQ_PROJECT_CHECKS`. Each check fixes an absolute executable path, an argument vector and a bounded timeout. MCP callers choose a check ID only. The runner never uses a shell, rejects shell interpreters/scripts, fixes the working directory to the configured project root, passes only a small environment allowlist, supports cancellation, caps combined output at 64 KiB and redacts common credentials. No checks are enabled by default, and the Cloudflare Worker does not import this module. This is a local validation primitive, not a complete autonomous execution/correction system.

## Project context (Phase 6)

src/projects/indexer.ts is enabled only when KINETIQ_PROJECT_ROOT is explicitly configured. It walks a bounded read-only file allowlist, skips symbolic links, sensitive names, binaries and common generated directories, and stores only file metadata and hashes. Search reads indexed files and returns short excerpts; file retrieval checks the stored hash so callers are told to reindex when a file changes. Project tools are local-only and are not imported by the Cloudflare Worker.

## Project context (Phase 6)

`src/projects/indexer.ts` is enabled only when `KINETIQ_PROJECT_ROOT` is explicitly configured. It walks a bounded read-only text-file allowlist, skips symbolic links, credential-like filenames, binaries and common generated directories, and stores only file metadata and hashes. Credential-like assignments and PEM private-key blocks are redacted from retrieved text. Search reads current indexed files and returns short excerpts; exact file retrieval checks the stored hash and asks callers to reindex if a file changed. Project tools are local-only and are not imported by the Cloudflare Worker.

## Task orchestration (Phase 5)

`src/orchestration/engine.ts` validates dependency graphs, owns plan/task lifecycle transitions, leases work to named workers with unique per-claim fencing tokens, enforces retry limits, recovers expired leases and blocks downstream tasks after terminal dependency failure. `src/orchestration/tools.ts` exposes these operations through the local Node MCP registry. The current implementation stores plans atomically as JSON documents using the existing `FileStore`. The store is single-process; multiple Node processes must not share the same data directory.

## Skill catalogue (Phase 4)

`src/skills/catalog.ts` owns skill validation, uniqueness, metadata listing/search, full retrieval and compatibility evaluation. `src/skills/builtins.ts` registers the initial Roblox Luau engineering and debugging/diagnosis instruction packages. `src/skills/tools.ts` exposes list, search, get and compatibility MCP tools through the shared core registry. The HTTP transport remains unchanged. Skill instructions are data delivered to connected agents; this phase does not execute instructions or interact with Roblox Studio.

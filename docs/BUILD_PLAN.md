# Build plan

Repository inspection identified a small TypeScript modular monolith with a custom Streamable HTTP MCP gateway. Keep later capabilities as modules registered with the gateway rather than rewriting the transport for each feature.

## Architecture decisions

- TypeScript runs directly in Node >= 22.18 using built-in type stripping; no compile step.
- The core runtime uses Node built-ins. The optional local Roblox Studio stdio adapter dynamically loads `@modelcontextprotocol/client` (a runtime dependency) only after explicit opt-in; the same package is used by the independent interoperability tests.
- Tests use `node:test`.
- MCP protocol target: 2026-07-28, plus legacy 2025-11-25 and 2025-06-18 support.
- Authentication uses a replaceable `AccessTokenVerifier` interface. The current implementation is a static bearer token for local/private deployments; an OAuth/JWT verifier can be added without changing request routing.
- Direct network binding stays disabled until TLS and a reviewed remote-deployment boundary exist.

## Phases and exit checks

| # | Phase | Exit check |
|---|---|---|
| 0 | Inspection and plan | repository and plan documented |
| 1 | Core | typecheck and regression tests pass |
| 2 | MCP gateway | independent maintained client discovers and invokes a tool |
| 3 | Authentication | authenticated client succeeds; missing/invalid credentials are denied; secret handling and health endpoint tested |
| 4 | Skills | client discovers and retrieves full skill instructions and compatibility metadata |
| 5 | Orchestration | decomposition, dependencies, transitions and recovery tested |
| 6 | Project context | retrieval updates when sample project changes |
| 7 | Adapters and Roblox | adapter contract tests; real Studio operations verified |
| 8 | Perception | real observations normalized and returned |
| 9 | Verification | execute, fail, correct and re-verify test |
| 10 | Integration | end-to-end platform tests pass |
| 11 | Docs and deployment | setup reproducible by a new developer |

## Deferred external integration

- Full OAuth 2.1 authorization-server discovery, PKCE sign-in, token refresh and hosted identity-provider integration require a deployment and identity-provider decision. Static bearer authentication does not claim to provide those features.
- Public remote deployment requires HTTPS/TLS termination, host/origin review, rate limiting, and an operational secret-rotation strategy. The current server refuses non-loopback binding.
- Phase 7 requires Roblox Studio and an existing Roblox MCP bridge for live adapter verification.

## Phase 4 — Skill engine

Exit checks: skill definitions are validated and uniquely registered; list/search return compact metadata with filters; retrieval returns the complete instructions for an exact skill ID; compatibility checks evaluate platform, task category and caller-supplied tools; built-in Roblox engineering and debugging skills have meaningful instructions; MCP and catalogue regression tests pass; the official MCP TypeScript SDK discovers and uses the new tools in CI. The catalogue must not claim to execute tasks or inspect a client's tool inventory automatically.


## Phase 5 — Local task orchestration

The orchestration engine is a local Node capability backed by the existing atomic filesystem document store. A plan contains up to 100 named tasks and a directed acyclic dependency graph. Tasks are claimed only after all dependencies have succeeded. Each claim is a bounded lease owned by a worker identifier; only the current lease owner may complete or fail a task. Expired leases can be recovered. Retry counts are bounded per task, and exhausted failures recursively block downstream tasks. Task results are JSON-only and limited to 32 KiB.

This is a single-process local queue, not a distributed scheduler. It does not execute arbitrary commands, perform remote filesystem access, or run engine operations. The Cloudflare Worker deliberately does not register these filesystem-backed tools. Future distributed execution requires a separately designed durable state backend and a local companion with explicit permissions.


## Phase 6 — Local project context and indexing

The project adapter is enabled only through the user's explicit KINETIQ_PROJECT_ROOT environment setting; MCP callers cannot provide arbitrary filesystem roots. It is read-only. The index stores relative paths, byte counts, modification times and SHA-256 hashes, not complete source contents. Search re-reads indexed files, ranks bounded excerpts and reports stale entries. File retrieval only accepts an exact path already indexed and rejects traversal, symlinks, excluded paths and changed content.

The traversal is bounded to 500 text files, 128 KiB per file, 4 MiB total and depth 10. It excludes secrets and credential-like paths, private keys/certificates, binary content, symlinks, dependency folders and common generated/cache outputs. The adapter is local Node only; the Cloudflare Worker must not register it.


## Phase 7 — Local Roblox Studio adapter

Build an opt-in, local stdio client for the official built-in Roblox Studio MCP server. Spawn only the documented Windows `mcp.bat` or macOS `StudioMCP` path; never accept executable paths, arguments or arbitrary commands from MCP callers. Use an explicit allowlist of read-only tools only. Skip upstream tools whose schemas cannot be represented fully by KINETIQ's validator. Never proxy editing, asset insertion, script execution or arbitrary Luau operations. A real Studio install and same-machine process are required for live verification; CI must use a fake client. The Cloudflare Worker must not import this adapter.


## Phase 8 — Studio perception

Use only the official read-only `get_studio_state` and `get_console_output` operations to build a normalized snapshot. Pass only the caller-supplied `studio_id`; do not infer additional required arguments. If the connected Studio version uses a schema with additional required parameters, report that observation as unavailable. Bound both each raw response and the combined snapshot. Screenshots, image interpretation and scene capture are not implemented in this phase.


## Phase 9 — Owner-allowlisted local checks (partial)

Allow the machine owner to configure a finite set of local validation commands through `KINETIQ_PROJECT_CHECKS`. Each check has a unique ID, absolute executable path, fixed argv array and bounded timeout. MCP callers can select an ID only. Disallow shell interpreters/scripts, shell mode, caller-provided cwd/env/args, and unbounded output. Run from the one explicitly configured project root, pass only a minimal environment allowlist, support MCP cancellation, cap runtime at 120 seconds and total output at 64 KiB, and redact common credentials before returning logs. No checks are configured by default. This is a verification primitive only; independent Studio/game acceptance, write-capable operations, correction and re-verification require later phases.

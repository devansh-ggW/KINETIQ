# Build plan

Repository at Phase 0: empty (no commits, no code). Greenfield.

## Decisions
- TypeScript run directly by Node >= 22.18 (type stripping); no build step.
- No runtime dependencies. The build environment has no npm access, so the official MCP SDK
  is not used. Revisit when it can be installed: less protocol code to own.
- Modular monolith in `src/`. Tests use `node:test`.
- MCP: 2026-07-28 (stateless), plus 2025-11-25 and 2025-06-18 for older clients.

## Phases (in order) and exit checks
| # | Phase | Exit check |
|---|---|---|
| 0 | Inspection and plan | these documents |
| 1 | Core | typecheck and tests pass |
| 2 | MCP gateway | independent client discovers and invokes a tool |
| 3 | Auth | client authenticates; unauthorized access denied |
| 4 | Skills | client discovers and retrieves skills |
| 5 | Orchestration | decomposition, dependencies, transitions, recovery tested |
| 6 | Project context | retrieval updates when sample project changes |
| 7 | Adapters and Roblox | adapter tests; real Studio operations verified |
| 8 | Perception | real observations normalized and returned |
| 9 | Verification | execute, fail, correct, re-verify test |
| 10 | Integration | end-to-end tests pass |
| 11 | Docs and deployment | setup reproducible by a new developer |

## External needs
- Phase 2: an MCP client on a developer machine (Claude Code or MCP Inspector).
- Phase 3: decide hosting and identity provider.
- Phase 7: Roblox Studio. Inspect existing Roblox MCP integrations before writing one.

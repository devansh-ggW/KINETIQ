# MCP tool reference

KINETIQ exposes tools through the existing MCP gateway. Tool input schemas are validated by the core registry before handlers run.

## Core tool

### `kinetiq_ping`

Input: optional `message` string (maximum 500 characters). Returns the supplied message, or `pong`, plus the KINETIQ version. This is a connectivity diagnostic, not a project operation.

## Skill catalogue tools

### `kinetiq_skills_list`

Optional filters: `platform`, `category`, `tags` and `limit` (1–100). Returns the total number of matching entries and compact skill metadata. Instruction bodies are omitted.

### `kinetiq_skills_search`

Required `query` string plus the optional list filters. Search is case-insensitive and requires every query term to match the skill's indexed metadata. It does not search full instruction bodies. Returns compact metadata only.

### `kinetiq_skill_get`

Required `skillId`. Returns all metadata and the full instruction body for the exact registered skill ID. Unknown IDs return a not-found tool error.

### `kinetiq_skill_check_compatibility`

Required `skillId` and `platform`; optional `taskCategory` and `availableTools`. Returns platform/task compatibility, missing required tools, missing recommended tools, and warnings. The tool inventory must be supplied by the caller; KINETIQ does not infer connected MCP tools from a client.

## Local task orchestration tools

These tools are registered by the local Node gateway only. They persist plans in the local `.kinetiq/tasks` directory by default; `KINETIQ_DATA_DIR` changes the data root.

- `kinetiq_task_plan_create` validates and stores a dependency graph.
- `kinetiq_task_plan_get` returns the current plan and task states.
- `kinetiq_task_claim` leases the next task whose dependencies have succeeded.
- `kinetiq_task_complete` records a bounded JSON result only when the caller supplies the exact `leaseToken` returned by the current claim.
- `kinetiq_task_fail` also requires that exact `leaseToken`, preventing a stale retry attempt from changing a newer lease.
- `kinetiq_task_recover` recovers expired leases and blocks tasks downstream of terminal failures.
- `kinetiq_task_plan_cancel` cancels pending/running tasks and clears their leases.

The scheduler is single-process and filesystem-backed. It does not execute the task description, cancel an already running external process, or provide distributed locking. The Cloudflare Worker does not expose these tools.

## Local project context tools

These tools are registered only when `KINETIQ_PROJECT_ROOT` points to an explicitly configured local directory.

- `kinetiq_project_index` scans bounded text files and stores paths, sizes, timestamps and hashes, not complete source contents.
- `kinetiq_project_search` searches the latest index and returns short excerpts; stale files are skipped.
- `kinetiq_project_file_read` retrieves one indexed file after path, root and content-hash checks.

The adapter is read-only. It excludes `.env` files, credential-like filenames and directories, private key/certificate files, symlinks, binary content, dependency folders and common build/cache outputs. Credential-like assignments and PEM private-key blocks are redacted from returned text. Limits are 500 files, 128 KiB per file, 4 MiB total and depth 10. Reindex after changing the project. These tools run only in the local Node gateway; the Cloudflare Worker cannot see a local filesystem.

## Owner-allowlisted local project checks

These tools are registered only when both `KINETIQ_PROJECT_ROOT` and a valid `KINETIQ_PROJECT_CHECKS` JSON configuration are provided to the local Node gateway.

- `kinetiq_project_check_list` lists check IDs and timeouts only; executable paths and arguments are not returned.
- `kinetiq_project_check_run` accepts a configured `checkId` and executes the owner-approved absolute executable with its fixed argument array. MCP callers cannot supply or alter the command, arguments, environment, working directory or timeout.

The runner uses `shell:false`, rejects common shell interpreters and shell-script extensions, runs from the fixed project root, enforces a maximum 120-second timeout and 64 KiB combined output cap, supports request cancellation, and redacts common credentials from output. No checks are enabled by default. The tools are local-only and are not registered in the Cloudflare Worker.

## Roblox Studio local tools

These tools are registered only when `KINETIQ_ROBLOX_STUDIO_ENABLED=true` is set in the local Node gateway process and a caller invokes `kinetiq_roblox_studio_connect`.

- `kinetiq_roblox_studio_connect` starts the official local Studio MCP client and exposes supported read-only tools.
- `kinetiq_roblox_studio_status` reports connection state and the names of tools exposed.
- `kinetiq_roblox_studio_observe` accepts a `studioId` and returns a timestamped, bounded snapshot of state and console output when both upstream schemas support safe calls using only `studio_id`; otherwise it lists the unavailable observations.
- `kinetiq_roblox_list_roblox_studios`, `kinetiq_roblox_get_studio_state`, `kinetiq_roblox_get_console_output`, `kinetiq_roblox_script_read`, `kinetiq_roblox_script_search`, `kinetiq_roblox_script_grep`, `kinetiq_roblox_search_game_tree` and `kinetiq_roblox_inspect_instance` are proxied only when the official server offers a supported input schema.

The adapter skips all other tools, including write and execution operations. It uses fixed documented Windows/macOS install paths, runs only on the same computer as Studio, and is not reachable from the hosted Worker. CI uses a fake client; manual Studio verification is still required.

## Bundled skills

- `roblox-luau-engineering` — practical workflow for inspecting and implementing typed Luau gameplay and infrastructure code.
- `roblox-debugging-diagnosis` — evidence-led root-cause investigation and regression verification.

## Scope boundary

The catalogue stores and delivers guidance. Task orchestration, local project context and read-only Studio inspection are implemented as separate local modules. The check runner can execute only owner-preconfigured validation commands. Writable Studio operations, independent live runtime verification and autonomous correction loops remain future work. The current catalogue returns at most 100 compact skill records per list/search request; pagination is not implemented.

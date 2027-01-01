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

## Bundled skills

- `roblox-luau-engineering` — practical workflow for inspecting and implementing typed Luau gameplay and infrastructure code.
- `roblox-debugging-diagnosis` — evidence-led root-cause investigation and regression verification.

## Scope boundary

The catalogue stores and delivers guidance. It does not execute skill instructions, edit Roblox Studio, validate live runtime behaviour, or orchestrate multi-step tasks. Those capabilities belong to later phases. The current catalogue returns at most 100 compact skill records per list/search request; pagination is not implemented.

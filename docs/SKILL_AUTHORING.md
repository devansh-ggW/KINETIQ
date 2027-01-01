# Skill authoring guide

Skills are structured, versioned instruction packages. They guide a connected agent; they are not scripts that KINETIQ executes.

## Required metadata

Each `SkillDefinition` supplies:

- `id`: unique lower-kebab identifier.
- `name`, `version`, `summary`, `description`.
- `category`, `tags`, `platforms`, and `taskCategories`.
- `supportedTools`, `requiredTools`, and `recommendedTools`.
- `prerequisites`, `acceptanceCriteria`, and complete `instructions`.

Versions use semantic-version syntax. The ID must be unique. Text fields must be non-empty and remain within the implementation's length bounds. Metadata arrays must contain unique, non-empty strings. Required and recommended tools must also appear in `supportedTools`.

## Writing reliable instructions

1. State the skill's mission and what is outside its scope.
2. Require the agent to inspect supplied project context before making assumptions.
3. Provide an ordered workflow that can be followed and checked.
4. Define expected outputs and acceptance criteria.
5. Include safety, security, performance and lifecycle concerns relevant to the platform.
6. Require evidence-based reporting and explicit unverified items.
7. Keep instructions actionable and specific. Do not claim that KINETIQ itself executes these instructions.

## Registration

Add the `SkillDefinition` to `src/skills/builtins.ts` through `registerBuiltinSkills`, or register it with a `SkillCatalog` instance from another trusted module. The main process registers built-in skills and skill MCP tools at startup.

Add catalogue tests for metadata validation, duplicate rejection, list/search filters, instruction retrieval, compatibility rules and MCP-level behaviour. Extend the official MCP SDK smoke test when an externally discoverable capability changes. Update `docs/MCP_TOOLS.md`, `README.md`, and `docs/BUILD_PROGRESS.md` to match the implementation.

## Compatibility semantics

- Platform must be explicitly supported.
- If a task category is supplied, it must be listed in `taskCategories` for `compatible: true`.
- Missing required tools make a skill incompatible.
- Missing recommended tools produce warnings but do not alone make a skill incompatible.
- An omitted tool inventory produces a warning; it is not proof that the client has those tools.

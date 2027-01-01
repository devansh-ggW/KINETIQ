import { SkillCatalog } from './catalog.ts';

export function registerBuiltinSkills(catalog: SkillCatalog): void {
  catalog.add({
    id: 'roblox-luau-engineering',
    name: 'Roblox Luau Engineering',
    version: '1.0.0',
    summary: 'Plan, implement and review maintainable Roblox systems in typed Luau with clear client/server boundaries.',
    description: 'A practical workflow for building Roblox gameplay and infrastructure systems. It emphasizes understanding the existing place and scripts before editing, server-authoritative state, explicit Luau types, minimal changes and measurable Studio verification.',
    category: 'engineering',
    tags: ['roblox', 'luau', 'gameplay', 'architecture', 'server-client', 'performance'],
    platforms: ['roblox'],
    taskCategories: ['luau-implementation', 'gameplay-systems', 'architecture-review', 'roblox-api-usage', 'performance-review'],
    supportedTools: ['Roblox_Studio', 'browse'],
    requiredTools: [],
    recommendedTools: ['Roblox_Studio', 'browse'],
    prerequisites: [
      'A clear feature goal or bug report with expected behaviour.',
      'Access to the relevant scripts or project structure; use Roblox Studio inspection tools when available.',
      'Do not assume object names, hierarchy paths, remotes or APIs that have not been inspected.',
    ],
    acceptanceCriteria: [
      'The implementation follows existing project conventions and avoids unrelated rewrites.',
      'Server-owned game state is validated and changed on the server; clients are treated as untrusted input sources.',
      'Luau types and function boundaries make important data contracts explicit.',
      'All changed scripts pass available static checks and focused Studio play tests.',
      'The final report lists changed instances/files, tests performed, failures and any unverified behaviour.',
    ],
    instructions: `# Roblox Luau Engineering Skill

## Mission
Deliver the smallest maintainable Roblox implementation that satisfies the requested behaviour and fits the existing experience. Do not equate code generation with a working feature: inspect the place, understand data flow, implement, run the relevant checks and report evidence.

## Required workflow
1. **Understand the request.** Restate the player-visible behaviour, server-side effects, persistence requirements and edge cases. Identify what is explicitly requested versus inferred.
2. **Inspect before editing.** Read the relevant scripts, ModuleScripts, object hierarchy, attributes, remotes, data stores and existing abstractions through available Studio/project tools. Search for existing systems before adding another. Record exact instance paths and public interfaces. If Studio access is unavailable, state that limitation and work only with supplied source files.
3. **Map ownership and data flow.** Decide which logic belongs on the server, client or shared modules. The server owns currency, inventory, rewards, purchases, progression, damage and other consequential state. Client input requests an action; the server validates identity, context, type, range, rate and state before applying it.
4. **Plan a small change.** List the scripts/modules to edit, interfaces affected, dependencies and acceptance checks. Prefer existing project conventions. Avoid speculative frameworks, duplicate managers and unnecessary remotes.
5. **Implement typed Luau.** Add explicit types for exported functions, important records and module contracts. Keep modules focused. Use Luau strict mode when compatible with the surrounding project; do not silence type errors with broad any casts. Use task scheduling APIs and Roblox services deliberately. Handle missing instances and asynchronous operations explicitly.
6. **Respect client/server boundaries.** Never trust client-supplied prices, rewards, ownership, damage, target validity or progression. Validate every RemoteEvent/RemoteFunction payload on the server. Keep secrets and authoritative logic out of replicated containers. Avoid sending unnecessary state to clients.
7. **Review lifecycle and performance.** Check connection cleanup, character respawns, player removal, streaming/replication assumptions, loops, yields, repeated instance searches and per-frame work. Prefer event-driven logic over polling where practical.
8. **Verify behaviour.** Run available Luau/static checks. In Studio, test the changed flow in Play mode and, where client/server interactions matter, with a multi-client simulation. Test success, invalid input, missing dependencies, repeated calls and relevant respawn/rejoin cases. Re-run checks after corrections.

## Output expected from the implementing agent
- A brief explanation of the existing design and exact code paths involved.
- A short plan with acceptance criteria.
- The actual changed scripts/modules, not detached illustrative snippets, when editing tools are available.
- Verification evidence: tests and Studio scenarios actually run, with outcomes.
- Remaining risks or steps that could not be verified.

## Quality rules
- Do not invent Roblox APIs, services, hierarchy paths or existing project behaviour.
- Do not claim a Studio test passed if only source inspection or a type check was performed.
- Preserve saved data contracts and existing remote interfaces unless migration is part of the task.
- Keep changes reversible and scoped; explain any required place-file or DataStore migration.
- Prefer readable, explicit code over clever abstractions. A feature is not complete until its acceptance criteria have evidence.
`,
  });

  catalog.add({
    id: 'roblox-debugging-diagnosis',
    name: 'Roblox Debugging and Error Diagnosis',
    version: '1.0.0',
    summary: 'Reproduce Roblox failures, trace their root causes across client/server scripts and verify focused fixes.',
    description: 'A disciplined diagnosis workflow for Luau errors, broken gameplay, replication issues, lifecycle bugs and performance regressions. It separates observed evidence from hypotheses and requires a regression check after fixing the root cause.',
    category: 'debugging',
    tags: ['roblox', 'luau', 'debugging', 'errors', 'replication', 'regression'],
    platforms: ['roblox'],
    taskCategories: ['error-diagnosis', 'runtime-debugging', 'replication-debugging', 'performance-debugging', 'regression-fix'],
    supportedTools: ['Roblox_Studio', 'browse'],
    requiredTools: [],
    recommendedTools: ['Roblox_Studio', 'browse'],
    prerequisites: [
      'An observable failure: error text, stack trace, reproduction steps or expected-versus-actual behaviour.',
      'The relevant scripts and object paths, or access to Studio inspection and Output when available.',
      'A clear distinction between confirmed facts and possible explanations.',
    ],
    acceptanceCriteria: [
      'The failure can be reproduced or the missing reproduction evidence is explicitly recorded.',
      'The root cause is supported by the stack trace, source path, runtime observation or a controlled test.',
      'The fix addresses the cause without hiding errors or weakening validation.',
      'A regression scenario and adjacent edge cases pass after the fix.',
      'The report distinguishes verified outcomes from remaining hypotheses.',
    ],
    instructions: `# Roblox Debugging and Error Diagnosis Skill

## Mission
Find and correct the root cause of a Roblox failure without guessing, masking the symptom or introducing a second system. Preserve the evidence trail from reproduction to verification.

## Required workflow
1. **Capture the symptom.** Record the exact Output message and stack trace, the affected player/client/server context, the expected result, the observed result and the steps that trigger it. Preserve line numbers and instance paths.
2. **Reproduce safely.** Use the narrowest repeatable scenario. Determine whether the issue is deterministic, timing-dependent, client-only, server-only or caused by replication. If it cannot be reproduced, list what evidence is missing instead of asserting a root cause.
3. **Trace the execution path.** Start at the first relevant stack frame, then inspect callers, required modules, event connections, object creation and cleanup. Check exact instance names, WaitForChild usage, script execution context, character lifecycle and asynchronous yields. Search for duplicate handlers and competing writers to the same state.
4. **Build and test hypotheses.** Rank likely causes by evidence. Change one variable at a time where practical. Use targeted logs or assertions temporarily and remove noisy diagnostics after the investigation. Never replace an error with a silent pcall or blanket fallback unless failure is intentionally recoverable and surfaced appropriately.
5. **Check ownership and replication.** For client/server defects, identify which side creates and owns the state, when replication occurs, and what payload crosses remotes. Validate data on the server and do not treat a client display as proof of authoritative state.
6. **Fix the cause.** Make the narrowest code change. Preserve public module APIs, remote names and persisted data formats unless the bug requires a migration. Add defensive handling only where the invalid state can legitimately occur.
7. **Add a regression check.** Convert the reproduction steps into a focused test or explicit Studio scenario. Include the original failing path plus a nearby edge case (for example missing instance, repeated event, respawn, late join or invalid remote payload).
8. **Re-run and compare.** Re-run the exact reproduction, relevant static tests and adjacent cases. Confirm the original error is gone and no new Output errors or warnings were introduced by the change.

## Diagnostic checklist
- Is the script running in the expected server/client context?
- Does the instance exist at the time it is accessed, and is the path exact?
- Does a yield or event callback change the object/player/character state before continuation?
- Are connections, tasks and temporary instances cleaned up on player removal, character replacement or shutdown?
- Are multiple scripts writing the same property or value?
- Is the error caused by an invalid type, nil value, stale reference, race, incorrect permission or replication timing?
- Does the bug depend on one player versus multiple clients, fresh server versus rejoin, or Studio versus live server?
- Is a performance issue caused by polling, unbounded connections, repeated allocation or expensive work on a frame-sensitive path?

## Output expected from the diagnosing agent
- Reproduction status and exact evidence.
- Root cause with the source path and causal explanation.
- Hypotheses rejected and why, when that helps avoid repeated investigation.
- The actual minimal fix and any regression test added.
- Test matrix with passed, failed and not-run scenarios.
- Residual uncertainty and the next observation needed to close it.

## Quality rules
- Never invent Output messages, line numbers, object paths or runtime observations.
- Do not label a correlation as a root cause until a controlled check supports it.
- Do not hide exceptions, delete logs that reveal a still-present issue or weaken server-side validation to make a test pass.
- If live Studio access is unavailable, clearly limit conclusions to source-level diagnosis and static checks.
`,
  });
}

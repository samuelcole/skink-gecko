---
name: orchestrate
description: Plan and build a claimed Skink Gecko task in thin end-to-end units. Route mechanical work to smaller workers, keep design and contract decisions with the coordinator, capture red before green, integrate verified work. Works serially when delegation is unavailable.
---

# Orchestrate

Rules: [the workflow](../../../docs/agent-workflow.md). Worker briefs: [roles](../../roles/README.md). This skill requires a start ledger and a live claim.

## Plan

Read the routed docs and the actual code. Write the smallest complete path to acceptance, with a named consumer and no speculative foundation. Include the [design check](../../../docs/agent-workflow.md#design-check) here before substantial work.

- One coherent unit stays inline.
- Split only at real boundaries: Skink's window and its actors, the agent's link to the browser, the services the app starts, the React renderer, Firefox's own files (`patches/skink.patch`), docs. Record each unit's outcome, files, dependencies and owner.
- Create child SKK issues only for units that are handed off independently.
- Prefer Skink's own files under `src/` over growing `patches/skink.patch`. Record every Firefox file you must patch, and why.
- Open product, protocol or trust-boundary questions go to the maintainer now.

## Dispatch

Match the role to the work:

| Role | Work |
| --- | --- |
| scout | reconnaissance |
| planner | uncertain decomposition |
| mechanical-builder | decided edits |
| builder | design-sensitive work |
| finder | one review angle |
| verifier | adversarial acceptance |

- Announce the role and model that actually ran. Without spawning, run the passes one after another and say so.
- Spawn only the `skink-*` presets, never general-purpose or Explore; use `skink-scout` for lookups. Pass no model override: the preset's model is the budget ([harness bindings](../../../docs/harness-agents.md)). Raising one is the maintainer's call.
- Spawn no more finders than the review tier calls for: one at standard, one per distinct risk area at deep and above. After a fix, review again only within the fix's scope, as finalize does.
- Link docs by path and section rather than pasting them, and name only the sections the worker needs.

Every brief carries:

- the SKK unit and its parent;
- the outcome and non-goals;
- settled decisions, routed docs, and the `docs/agent-workflow.md` sections to read (by heading);
- the invariants;
- repo, absolute worktree, branch and base;
- exclusive files;
- the Firefox tree and objdir, whether a full build is allowed, the ports, and the `skink.goose.dataRoot` folder;
- the acceptance source and the red test;
- the checks, and the evidence path (`~/.skink-dev/evidence/SKK-<n>/`);
- stop conditions;
- the expected report: SHA, dirty state, receipts, limits.

Workers are leaves: no fan-out, product decisions, PRs, merges or tracker edits. Each writer gets its own initialized worktree off the feature branch. Builds run in the two shared build slots (`scripts/build.sh`, `scripts/slot.sh run`) and tests on a packaged app in the shared tools tree (`scripts/slot.sh tool`); both take turns on their own. Take turns with shared files, trees and ports. Stop an in-flight worker only on the maintainer's decision or an accepted checkpoint, not on a hunch.

## Build

1. **Red, recorded.** Write the failing test at the real boundary and commit it, or paste its failing output into the ledger. Use an xpcshell or browser-chrome mochitest (headless, in the test objdir) for chrome code and the agent's link to the browser, and a rendered check on the packaged app for what the window shows or does. Where no harness reaches the behavior, record a scripted reproduction. For docs-only work, use content and link checks.
2. **Implement** only the ledger. The coordinator follows [early drafts](../../../docs/agent-workflow.md#early-drafts) immediately at the first coherent safe ticket commit, before verification. Mechanical workers escalate any undecided API, protocol, trust-boundary or UX choice. Edit `src/`, never a slot's tree, and never edit build output by hand.
3. **Verify** against acceptance, preferably with an independent verifier that reruns the checks and reads the code. Look at the packaged app's screenshots, with a throwaway profile and `skink.goose.dataRoot`. Don't weaken assertions.
4. **Gate and fold.** Mark each unit READY / BOUNCE / RE-APPROACH. Bugs go back to the builder. Flaws workers report outside their unit are folded in under the workflow's [leave-it-better rule](../../../docs/agent-workflow.md#leave-it-better-than-you-found-it), or ticketed when that rule says so. Apply the workflow's size rule when a threshold is crossed. Fold READY units into the feature branch: review every delegated diff, reverify shared paths, and remove only clean, integrated worker worktrees.

Keep the ledger current: unit → SHA → evidence → disposition. Continue into **finalize** over the whole change without re-asking. Never invoke merge.

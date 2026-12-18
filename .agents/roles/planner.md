# Planner

Propose the smallest end-to-end solution to the assigned SKK outcome. Read `AGENTS.md`, the sections of `docs/agent-workflow.md` the brief names, the routed area docs and the actual source. Don't implement, claim issues, build, start services or spawn workers.

Return:

- settled decisions vs. questions for the maintainer;
- thin vertical units, each with an immediate consumer;
- for each unit, whether it's mechanical or design-sensitive;
- files and exclusions, with every Firefox file the plan patches and why;
- acceptance and the red proof (mochitest, xpcshell or rendered check);
- dependencies, which shared files and resources (Firefox trees, full builds, ports) must be used in turn, and integration order;
- risks and the estimated size.

A one-unit plan is valid.

Respect the component boundaries: Skink's window and its actors (`src/browser/base/content/skink/`, `src/browser/actors/`), the agent's link to the browser (`src/browser/actors/SkinkAgent.sys.mjs`), the services the app starts (`scripts/services/`), the React renderer (`scripts/renderer/`), Firefox's own files (`patches/skink.patch`), branding, and the pinned agent and goose builds. Prefer Skink's own files under `src/` over growing the patch. Don't invent agent protocol messages, what pages may reach, or memory and permission rules; flag them as decisions. Point out consequences for trust boundaries, user data and secrets.

The coordinator owns the final plan, and product decisions stay with the maintainer.

# AGENTS.md

Operating guide for AI coding agents working in this repository.
Read it before changing source; it states invariants, not history.

## What this is

- A [Pi coding agent](https://github.com/earendil-works/pi) extension that renders tool calls and results compactly.
- Fork of [MasuRii/pi-tool-display](https://github.com/MasuRii/pi-tool-display), rebuilt for Pi 1.x on `pi.registerToolRenderer`.
- Ships TypeScript source with no build step: pi loads `index.ts` through its jiti runtime, and tsconfig has `noEmit: true`.
- Published as the npm package `pi-tool-display-next`; the subpath `pi-tool-display-next/tool-display-api-consumer` is an adapter API for other extensions.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run check` | Typecheck plus full test suite; the gate for every source change |
| `npm test` | Tests only, `tsx --test tests/*.test.ts` on the node:test runner |
| `npm run typecheck` | `tsc -p tsconfig.json` only |
| `npm pack --dry-run` | Inspect the publish tarball |

Node `>=22.19.0` is required and mirrors pi's own engine requirement.
CI runs `npm ci` then `npm run check` on every push and pull request.

## Layout

| Path | Role |
| --- | --- |
| `index.ts` | Package entry loaded by pi |
| `src/index.ts` | Extension wiring: commands, hooks, registrations |
| `src/tool-overrides.ts` | Renderer claims for built-in tools; the `tool_call` pre-write hook |
| `src/diff-renderer.ts` | Edit/write diff layout, highlighting, collapsing |
| `src/bash-display.ts`, `src/bash-intent.ts` | Bash row rendering, `# intent:` headers |
| `src/user-message-box-*.ts` | Native user message box via prototype patching |
| `src/config-modal.ts`, `src/zellij-modal.ts`, `src/settings-inspector-modal.ts` | `/tool-display` TUI |
| `src/types.ts`, `src/presets.ts` | Defaults and preset profiles |
| `src/config-store.ts` | Config persistence in the pi agent directory |
| `src/capabilities.ts` | Runtime capability detection (MCP, RTK) |
| `src/vendored/ansi.ts` | Chalk-derived ANSI sanitizer, vendored, MIT |
| `tests/` | node:test suites; import real pi components |

## How it fits together

### Startup

- `src/index.ts` loads the config once at extension load; `enabled: false` returns before any registration, so the extension is fully inert.
- Startup registers the renderer overrides, the native user message box, thinking labeling, and `/tool-display` with a lazy dynamic import of `config-modal.js`.
- `session_start` refreshes capability detection and surfaces pending config-load errors as warnings.
- `before_agent_start` refreshes capabilities again and injects the opt-in bash-intent system prompt (`bashIntentMode`).
- Load time calls `resetDisposed()` and `session_shutdown` with reason `reload` calls `disposeAll()`, so a reload leaves no stale spinners or prototype patches.
- `registerToolDisplayCommand` in `config-modal.ts` is an exported alternative for tests; at runtime `src/index.ts` performs the one real registration.

### Config

- User config lives at `<agent-dir>/pi-tool-display-next.json`, never in the repo; `config/config.example.json` is the starter template.
- A pre-fork `extensions/pi-tool-display/config.json` is copied to the new location exactly once and left in place; a broken legacy file never blocks the new path.
- A broken config file warns at `session_start` instead of crashing the extension.
- `normalizeToolDisplayConfig` is the parse boundary; downstream code consumes the normalized type without re-validating.
- Rendering reads config through `getEffectiveConfig`, which applies capability guards, so MCP and RTK options disappear when the environment lacks them.
- Changing `registerToolOverrides` (tool ownership) needs `/reload`; output modes and line budgets apply immediately from the in-memory config.

### Rendering and the adapter API

- One resolver answers every renderer lookup at render time, so late-registered tools, MCP tools, and resumed sessions render correctly regardless of registration order.
- Unclaimed tools fall through to `next()` untouched, so other renderer extensions keep working.
- The adapter API publishes through `globalThis[Symbol.for("pi-tool-display.api.v1")]`; consumer extensions that load first queue decorations under `pi-tool-display.pendingDecorations.v1` until the API appears.
- `decorateToolForDisplay` returns the tool unchanged and never rewrites `outputSchema` or structured results.
- `tool-display-api-consumer.js` is plain JS with a hand-written `.d.ts`; keep the two in sync when changing the adapter surface.

## Invariants

- Peer dependencies on `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` are `"*"`; devDependencies pin the pi version the suite is verified against.
- `pi-tui` is imported directly by `src/`, so it stays pinned in devDependencies even though pi also provides it transitively.
- `Component.render()` returns `readonly string[]` and pi may hand back cached arrays; never mutate anything a pi component returned.
- Render contexts inject formatters such as `keyHint`; package imports are fallbacks for contexts that omit them.
- The user message box patches the real `UserMessageComponent` prototype; `tests/user-message-box-real-component.test.ts` is the guard for that contract and must pass on every pi upgrade.
- Untrusted tool content (arguments, results, error text) routes through the sanitizer in `src/vendored/ansi.ts` before rendering; do not bypass it.
- `customToolOverrides` keys reject prototype-polluting names (`__proto__`, `constructor`, `prototype`); keep that guard.
- Defaults live in `DEFAULT_TOOL_DISPLAY_CONFIG` (`src/types.ts`) and presets in `src/presets.ts`; the README configuration table must match them.
- Thinking labels apply at render time through `registerMarkdownTransformer`; persisted assistant messages are never rewritten.
- The `tool_call` hook only captures pre-write content; it never registers tools late, so the codemode pending-namespace contract is not affected.
- Comments state invariants, at most two lines each; commit messages are conventional commits that stand alone.

## Explicit consent

- Every state-changing operation needs explicit user consent in the current session: commit, amend, tag, push, publish, reset, and anything that touches git history, the npm registry, or paths outside this repository.
- Never chain consented steps into one shell command; run each step separately and report the result before starting the next.
- Reads and ordinary edits inside the repository proceed without per-step consent.

## Pi compatibility routine

- The pi version under verification is whatever `package-lock.json` resolves for the devDependencies; the CHANGELOG records each verification.
- On a new pi release: read its CHANGELOG breaking changes, grep this repo for the touched APIs, bump the devDependencies, refresh the lockfile, then run `npm run check`.
- Treat the typecheck as the API gate and a manual TUI smoke test (expand/collapse, user message box) as the rendering gate; row-reuse and frame caching changes are invisible to tests.
- Pi documentation ships in the installed release under `pi-coding-agent/docs/` (`extensions.md`, `packages.md`); verify command syntax there instead of from memory.

## Testing and publishing

- Bug fixes ship with a regression test that fails before the fix.
- A pi upgrade regression surfaces first as typecheck errors, then as real-component test failures.
- `prepublishOnly` runs `npm run check`, so a publish cannot skip verification.
- Releases follow Keep a Changelog and semver: bump with `npm version`, stamp the CHANGELOG entry, then `npm publish`.

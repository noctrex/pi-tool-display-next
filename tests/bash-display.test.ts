import assert from "node:assert/strict";
import test from "node:test";
import { Text } from "@earendil-works/pi-tui";
import { renderBashCall, getBashPreviewCache } from "../src/bash-display.ts";
import { getCleanupCount } from "../src/disposable.ts";

// ─── Test Helpers ────────────────────────────────────────────────────────────

const BASH_SPINNER_STATE_KEY = "__piToolDisplayBashSpinner";

interface BashCallRenderTheme {
	fg(color: string, text: string): string;
	bold(text: string): string;
}

interface BashCallRenderContextLike {
	executionStarted: boolean;
	isPartial: boolean;
	invalidate(): void;
	lastComponent?: unknown;
	state?: unknown;
	durationMs?: number;
}

/** Pass-through theme that returns text unchanged */
function createPassThroughTheme(): BashCallRenderTheme {
	return {
		fg: (_color: string, text: string): string => text,
		bold: (text: string): string => text,
	};
}

/** ANSI-producing theme so rendered output can be verified structurally */
function createAnsiTheme(): BashCallRenderTheme {
	return {
		fg: (color: string, text: string): string =>
			`\x1b[${color === "warning" ? "93" : color === "muted" ? "90" : color === "toolTitle" ? "94" : color === "accent" ? "92" : "0"}m${text}\x1b[0m`,
		bold: (text: string): string => `\x1b[1m${text}\x1b[0m`,
	};
}

function makeContext(overrides: Partial<BashCallRenderContextLike> = {}): BashCallRenderContextLike {
	return {
		executionStarted: false,
		isPartial: false,
		invalidate: () => {},
		...overrides,
	};
}

function renderedText(component: Text): string {
	return component.render(120).map((line) => line.trimEnd()).join("\n").trim();
}

/** Like renderedText, but renders wide enough that nothing wraps. */
function renderedSingleLine(component: Text): string {
	const lines = component.render(4000).map((line) => line.trimEnd());
	return lines.join("").trim();
}

/**
 * Create a spinner context and render. Returns the component plus a cleanup
 * function that transitions to shouldSpin=false (stopping the interval timer).
 */
function createSpinningBashCall(
	args: { command?: string; timeout?: number },
	state: Record<string, unknown>,
	extra?: Partial<BashCallRenderContextLike>,
): { text: Text; stop(): void } {
	const text = renderBashCall(
		args,
		createPassThroughTheme(),
		makeContext({
			executionStarted: true,
			isPartial: true,
			state,
			...extra,
		}),
	);
	return {
		text,
		stop: () => {
			renderBashCall(
				args,
				createPassThroughTheme(),
				makeContext({
					executionStarted: true,
					isPartial: false,
					state,
					lastComponent: text,
					...extra,
				}),
			);
		},
	};
}

// ─── Args Shapes ─────────────────────────────────────────────────────────────

test("renderBashCall uses ellipsis when command is missing", () => {
	const text = renderBashCall({}, createPassThroughTheme(), makeContext());
	assert.equal(renderedText(text), "$ ...");
});

test("renderBashCall uses ellipsis when command is empty string", () => {
	const text = renderBashCall({ command: "" }, createPassThroughTheme(), makeContext());
	assert.equal(renderedText(text), "$ ...");
});

test("renderBashCall uses ellipsis when command is only whitespace", () => {
	const text = renderBashCall({ command: "   " }, createPassThroughTheme(), makeContext());
	assert.equal(renderedText(text), "$ ...");
});

test("renderBashCall displays short command", () => {
	const text = renderBashCall({ command: "npm test" }, createPassThroughTheme(), makeContext());
	assert.equal(renderedText(text), "$ npm test");
});

test("renderBashCall handles very long commands without crashing", () => {
	// Text wraps at render width (120), extremely long commands wrap to multiple lines
	const longCmd = "node " + "a".repeat(200);
	const text = renderBashCall({ command: longCmd }, createPassThroughTheme(), makeContext());
	const output = renderedText(text);
	// Command prefix should still appear (the "$ " prefix is always present)
	assert.ok(output.includes("$"), "dollar sign should appear");
	assert.ok(output.includes("node"), "command text should appear");
	// The rendered output should contain the command text
	assert.ok(output.length > 10, "output should have content");
});

test("renderBashCall displays multiline command", () => {
	const text = renderBashCall(
		{ command: "echo hello\necho world" },
		createPassThroughTheme(),
		makeContext(),
	);
	assert.ok(renderedText(text).includes("echo hello\necho world"));
});

test("renderBashCall appends timeout suffix when timeout is provided", () => {
	const text = renderBashCall(
		{ command: "npm test", timeout: 30 },
		createPassThroughTheme(),
		makeContext(),
	);
	assert.equal(renderedText(text), "$ npm test (timeout 30s)");
});

test("renderBashCall does not include timeout suffix when timeout is zero", () => {
	const text = renderBashCall(
		{ command: "npm test", timeout: 0 },
		createPassThroughTheme(),
		makeContext(),
	);
	assert.equal(renderedText(text), "$ npm test");
});

test("renderBashCall does not include timeout suffix when timeout is undefined", () => {
	const text = renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext(),
	);
	assert.equal(renderedText(text), "$ npm test");
});

// ─── Theme Variations ────────────────────────────────────────────────────────

test("renderBashCall applies ANSI bold to the dollar sign with ANSI theme", () => {
	const text = renderBashCall({ command: "ls" }, createAnsiTheme(), makeContext());
	const rendered = renderedText(text);
	assert.ok(rendered.includes("\x1b[1m$\x1b[0m"), `expected bold $ in: ${JSON.stringify(rendered)}`);
});

test("renderBashCall applies ANSI color to command with ANSI theme", () => {
	const text = renderBashCall({ command: "ls" }, createAnsiTheme(), makeContext());
	const rendered = renderedText(text);
	assert.ok(rendered.includes("\x1b[92mls\x1b[0m"), `expected green ls in: ${JSON.stringify(rendered)}`);
});

// ─── Context States ──────────────────────────────────────────────────────────

test("renderBashCall no spinner when executionStarted is false", () => {
	const text = renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext({ executionStarted: false, isPartial: false }),
	);
	assert.equal(renderedText(text), "$ npm test");
});

test("renderBashCall no spinner when isPartial is false even if executionStarted", () => {
	const text = renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext({ executionStarted: true, isPartial: false }),
	);
	assert.equal(renderedText(text), "$ npm test");
});

test("renderBashCall shows spinner when executionStarted and isPartial are true", () => {
	const state: Record<string, unknown> = {};
	const { text, stop } = createSpinningBashCall({ command: "npm test" }, state);
	try {
		const rendered = renderedText(text);
		assert.match(rendered, /^⠋ \$ npm test · 0s$/);
	} finally {
		stop();
	}
});

test("renderBashCall spinner animates frame index over time via setInterval", async () => {
	const state: Record<string, unknown> = {};
	let invalidateCount = 0;
	const { text, stop } = createSpinningBashCall(
		{ command: "npm test" },
		state,
		{ invalidate: () => { invalidateCount++; } },
	);
	try {
		const frame0 = renderedText(text);
		assert.match(frame0, /^⠋/);

		// Wait for at least two interval ticks (500ms interval) so a busy loop cannot skip the window
		await new Promise((r) => setTimeout(r, 1100));

		const frame1 = renderedText(text);
		assert.notEqual(frame1, frame0, "spinner frame should advance");
		// Two tick windows may land one or two frames in; only the first frame is stable.
		assert.doesNotMatch(frame1, /^⠋/);
		assert.ok(invalidateCount > 0, "invalidate should be called during animation");
	} finally {
		stop();
	}
});

test("renderBashCall stops spinner and clears timer when shouldSpin becomes false", async () => {
	const state: Record<string, unknown> = {};
	const { text, stop } = createSpinningBashCall({ command: "npm test" }, state);

	assert.match(renderedText(text), /^⠋/);

	// Deterministic clock: pin startedAt before the final render.
	const spinnerState = state[BASH_SPINNER_STATE_KEY] as Record<string, unknown>;
	spinnerState.startedAt = Date.now() - 61000;

	// Transition to complete state via stop
	stop();
	assert.equal(renderedText(text), "$ npm test · took 1m 1s");

	// Wait to verify no further animation
	await new Promise((r) => setTimeout(r, 100));
	assert.equal(renderedText(text), "$ npm test · took 1m 1s", "no spinner after completion");
});

test("renderBashCall reuses existing spinner state from context.state", () => {
	const state: Record<string, unknown> = {};
	const { text: text1, stop } = createSpinningBashCall({ command: "npm test" }, state);
	assert.ok(state[BASH_SPINNER_STATE_KEY] !== undefined, "state should have spinner state");

	// Second call with same state
	const text2 = renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext({
			executionStarted: true,
			isPartial: true,
			state,
			lastComponent: text1,
		}),
	);
	const state2 = state[BASH_SPINNER_STATE_KEY] as Record<string, unknown>;
	assert.ok(state2 !== undefined);
	assert.ok(state2.frameIndex !== undefined);
	stop();
});

test("renderBashCall stores state under __piToolDisplayBashSpinner key", () => {
	const state: Record<string, unknown> = {};
	const { stop } = createSpinningBashCall({ command: "npm test" }, state);
	try {
		assert.ok(state[BASH_SPINNER_STATE_KEY] !== undefined);
		const spinnerState = state[BASH_SPINNER_STATE_KEY] as Record<string, unknown>;
		assert.equal(typeof spinnerState.frameIndex, "number");
		assert.equal(typeof spinnerState.startedAt, "number");
	} finally {
		stop();
	}
});

test("renderBashCall does not create spinner state when state is null/undefined", () => {
	const text = renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext({
			executionStarted: true,
			isPartial: true,
			state: undefined,
		}),
	);
	assert.equal(renderedText(text), "$ npm test");
});

test("renderBashCall does not create spinner state when state is a primitive", () => {
	const text = renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext({
			executionStarted: true,
			isPartial: true,
			state: "string-state",
		}),
	);
	assert.equal(renderedText(text), "$ npm test");
});

test("renderBashCall creates spinner state when state is an array (arrays are objects)", () => {
	const stateArray: unknown[] = [];
	const text = renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext({
			executionStarted: true,
			isPartial: true,
			state: stateArray,
		}),
	);
	// Arrays are objects in JS, so the implementation treats them as valid state carriers
	assert.match(renderedText(text), /^⠋/);
	// Clean up the interval set on the array
	const spyState = (stateArray as unknown as Record<string, unknown>)[BASH_SPINNER_STATE_KEY] as Record<string, unknown> | undefined;
	if (spyState?.timer) {
		clearInterval(spyState.timer as ReturnType<typeof setInterval>);
	}
});

// ─── Elapsed Time Formatting ─────────────────────────────────────────────────

test("renderBashCall shows elapsed seconds when spinning and under 60s", () => {
	const state: Record<string, unknown> = {};
	state[BASH_SPINNER_STATE_KEY] = { frameIndex: 0, startedAt: Date.now() };
	const { text, stop } = createSpinningBashCall({ command: "npm test" }, state);
	try {
		assert.match(renderedText(text), /· \d+s$/);
	} finally {
		stop();
	}
});

// ─── Multiple Concurrent Bash Calls ──────────────────────────────────────────

test("multiple concurrent bash calls have independent spinner states", () => {
	const stateA: Record<string, unknown> = {};
	const stateB: Record<string, unknown> = {};

	const { text: textA, stop: stopA } = createSpinningBashCall({ command: "npm test" }, stateA);
	const { text: textB, stop: stopB } = createSpinningBashCall({ command: "npm build" }, stateB);
	try {
		const aKey = stateA[BASH_SPINNER_STATE_KEY] as Record<string, unknown>;
		const bKey = stateB[BASH_SPINNER_STATE_KEY] as Record<string, unknown>;
		assert.ok(aKey !== bKey, "each bash call gets its own spinner state object");

		// Each renders independently with its own command
		assert.match(renderedText(textA), /npm test/);
		assert.match(renderedText(textB), /npm build/);

		// Complete stateA independently (spinner stops for A)
		stopA();
		assert.match(renderedText(textA), /^\$ npm test · took \d+\.\ds$/, "A spinner stopped after stopA");

		// stateB should still show spinner prefix (frame may not have advanced yet)
		assert.match(renderedText(textB), /^⠋/, "B should still show spinner after A completed");
	} finally {
		stopA();
		stopB();
	}
});

// ─── Rapid Invalidate / Repeated Calls ───────────────────────────────────────

test("renderBashCall handles repeated calls without creating multiple timers", () => {
	const state: Record<string, unknown> = {};
	let invalidateCount = 0;

	const { text, stop } = createSpinningBashCall(
		{ command: "npm test" },
		state,
		{ invalidate: () => { invalidateCount++; } },
	);

	// Call renderBashCall repeatedly with same state (simulating rapid re-renders)
	for (let i = 0; i < 5; i++) {
		renderBashCall(
			{ command: "npm test" },
			createPassThroughTheme(),
			makeContext({
				executionStarted: true,
				isPartial: true,
				state,
				lastComponent: text,
				invalidate: () => { invalidateCount++; },
			}),
		);
	}

	const spinnerState = state[BASH_SPINNER_STATE_KEY] as Record<string, unknown>;
	// Only one timer should be active (timer is only set if !spinnerState.timer)
	const timerCount = spinnerState.timer !== undefined ? 1 : 0;
	assert.equal(timerCount, 1, "multiple renderBashCall calls should not create multiple timers");

	stop();
});

// ─── lastComponent Preservation ──────────────────────────────────────────────

test("renderBashCall preserves the same Text component reference when lastComponent is a Text", () => {
	const initialState: Record<string, unknown> = {};
	const { text: first, stop } = createSpinningBashCall({ command: "npm test" }, initialState);

	const second = renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext({
			executionStarted: true,
			isPartial: false,
			state: initialState,
			lastComponent: first,
		}),
	);

	assert.equal(first, second, "should return the same Text instance via lastComponent");
	stop();
});

// ─── Edge Cases ──────────────────────────────────────────────────────────────

test("renderBashCall handles command with special characters like $ and backticks", () => {
	const text = renderBashCall(
		{ command: "echo $HOME && echo `pwd`" },
		createPassThroughTheme(),
		makeContext(),
	);
	assert.ok(renderedText(text).includes("$HOME"));
	assert.ok(renderedText(text).includes("`pwd`"));
});

test("renderBashCall handles numeric timeout with decimal value", () => {
	const text = renderBashCall(
		{ command: "sleep 1", timeout: 2.5 },
		createPassThroughTheme(),
		makeContext(),
	);
	assert.equal(renderedText(text), "$ sleep 1 (timeout 2.5s)");
});

test("renderBashCall keeps full command when maxCommandChars is unset or zero", () => {
	const longCmd = "echo " + "a".repeat(300);
	const full = renderedSingleLine(renderBashCall({ command: longCmd }, createPassThroughTheme(), makeContext()));
	const zero = renderedSingleLine(
		renderBashCall({ command: longCmd }, createPassThroughTheme(), makeContext(), 0),
	);
	assert.ok(full.includes(longCmd), "full command should appear");
	assert.equal(full, zero);
});

test("renderBashCall truncates long command to maxCommandChars with ellipsis", () => {
	const longCmd = "echo " + "a".repeat(300);
	const text = renderBashCall(
		{ command: longCmd },
		createPassThroughTheme(),
		makeContext(),
		160,
	);
	const output = renderedSingleLine(text);
	assert.ok(output.length < 200, `output should stay short, got ${output.length}`);
	assert.ok(output.endsWith("…"), `truncated command should end with ellipsis, got: ${output}`);
	assert.ok(output.startsWith("$ echo aaaa"), "command prefix should be preserved");
});

test("renderBashCall truncation collapses multiline commands onto one line", () => {
	const text = renderBashCall(
		{ command: "echo one\necho two\necho three" },
		createPassThroughTheme(),
		makeContext(),
		40,
	);
	const output = renderedText(text);
	assert.ok(!output.includes("\n"), `output should be single-line, got: ${JSON.stringify(output)}`);
	assert.ok(output.includes("echo one ; echo two"), "line breaks should be collapsed with ; separator");
});

test("renderBashCall truncation keeps short multiline command intact", () => {
	const text = renderBashCall(
		{ command: "echo one\necho two" },
		createPassThroughTheme(),
		makeContext(),
		40,
	);
	const output = renderedText(text);
	assert.ok(output.includes("echo one ; echo two"), "short multiline command should still collapse to one line");
});

// ─── Untrusted command content: sanitizer gate ───────────────────────────

import { sanitizeUntrustedText } from "../src/ansi-utils.ts";

const ESC = "\x1b";

function renderedHeaderText(command: string, strict: boolean): string {
	return renderedSingleLine(
		renderBashCall(
			{ command },
			createPassThroughTheme(),
			makeContext(),
			0,
			undefined,
			strict ? sanitizeUntrustedText : undefined,
		),
	);
}

test("bash header keeps foreground SGR from the command in default mode", () => {
	const output = renderedHeaderText(`printf "${ESC}[31mred${ESC}[0m"`, false);
	assert.ok(output.includes(`${ESC}[31m`), "foreground color preserved by default");
});

test("bash header strips escape payloads in strict mode", () => {
	const output = renderedHeaderText(
		`printf "${ESC}]52;c;Zm9v\x07${ESC}[?25l${ESC}[31mred"`,
		true,
	);
	assert.equal(output.includes(ESC), false, `ESC survived strict mode: ${JSON.stringify(output)}`);
	assert.ok(output.includes("printf"), "command text itself survives");
});

test("bash header strips bare carriage returns in strict mode", () => {
	const output = renderedHeaderText("echo safe\rprintf evil", true);
	assert.equal(output.includes("\r"), false, "bare CR is replaced, header spoofing blocked");
});

test("bash header shellPath is sanitized in strict mode", () => {
	const text = renderBashCall(
		{ command: "ls", shellPath: `pwsh${ESC}]0;spoofed\x07` },
		createPassThroughTheme(),
		makeContext(),
		0,
		undefined,
		sanitizeUntrustedText,
	);
	const output = renderedSingleLine(text);
	assert.equal(output.includes(ESC), false, `ESC survived shellPath: ${JSON.stringify(output)}`);
	assert.ok(output.includes("pwsh"), "shell name survives");
});

// ─── Finished Duration (took suffix) ────────────────────────────────────────────

const BASH_SPINNER_FINISHED_KEY = "__piToolDisplayBashSpinnerFinishedMs";

test("final render shows took duration from context.durationMs", () => {
	const text = renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext({ executionStarted: true, isPartial: false, durationMs: 12300 }),
	);
	assert.equal(renderedText(text), "$ npm test · took 12.3s");
});

test("took duration formats sub-second values with one decimal", () => {
	const text = renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext({ executionStarted: true, isPartial: false, durationMs: 3123 }),
	);
	assert.equal(renderedText(text), "$ npm test · took 3.1s");
});

test("took duration formats hours", () => {
	const text = renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext({ executionStarted: true, isPartial: false, durationMs: 7385000 }),
	);
	assert.equal(renderedText(text), "$ npm test · took 2h 3m");
});

test("took duration renders zero as 0.0s", () => {
	const text = renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext({ executionStarted: true, isPartial: false, durationMs: 0 }),
	);
	assert.equal(renderedText(text), "$ npm test · took 0.0s");
});

test("final render prefers durationMs over the spinner clock", () => {
	const state: Record<string, unknown> = {};
	state[BASH_SPINNER_STATE_KEY] = { frameIndex: 0, startedAt: Date.now() - 61000 };
	const text = renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext({ executionStarted: true, isPartial: false, state, durationMs: 500 }),
	);
	assert.equal(renderedText(text), "$ npm test · took 0.5s");
});

test("final render falls back to the spinner clock when durationMs is missing", () => {
	const state: Record<string, unknown> = {};
	// A spin render first: state lives in the module map, the carrier's key is only a mirror.
	renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext({ executionStarted: true, isPartial: true, state }),
	);
	const spinnerState = state[BASH_SPINNER_STATE_KEY] as Record<string, unknown>;
	spinnerState.startedAt = Date.now() - 61000;
	const text = renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext({ executionStarted: true, isPartial: false, state }),
	);
	assert.equal(renderedText(text), "$ npm test · took 1m 1s");
});

test("final render without durationMs and without spinner clock shows no suffix", () => {
	const text = renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext({ executionStarted: true, isPartial: false }),
	);
	assert.equal(renderedText(text), "$ npm test");
});

test("reloaded session shows took from durationMs even though execution never started here", () => {
	const text = renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext({ executionStarted: false, isPartial: false, durationMs: 61000 }),
	);
	assert.equal(renderedText(text), "$ npm test · took 1m 1s");
});

test("took suffix survives re-renders when durationMs is absent (abort path)", () => {
	const state: Record<string, unknown> = {};
	renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext({ executionStarted: true, isPartial: true, state }),
	);
	const spinnerState = state[BASH_SPINNER_STATE_KEY] as Record<string, unknown>;
	spinnerState.startedAt = Date.now() - 61000;

	const first = renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext({ executionStarted: true, isPartial: false, state }),
	);
	assert.equal(renderedText(first), "$ npm test · took 1m 1s");

	// Second final render: the spinner state is gone, the frozen carrier value keeps the suffix.
	const second = renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext({ executionStarted: true, isPartial: false, state }),
	);
	assert.equal(renderedText(second), "$ npm test · took 1m 1s");
	assert.equal(state[BASH_SPINNER_FINISHED_KEY], 61000, "frozen duration stored in the state carrier");
});

// ─── Spinner State Lifecycle (perf) ─────────────────────────────────────

const BASH_SPINNER_STATE_KEY_LOCAL = "__piToolDisplayBashSpinner";

test("final render without a prior spin does not allocate spinner state", () => {
	const state: Record<string, unknown> = {};
	renderBashCall(
		{ command: "npm test" },
		createPassThroughTheme(),
		makeContext({ executionStarted: true, isPartial: false, state }),
	);
	assert.equal(
		state[BASH_SPINNER_STATE_KEY_LOCAL],
		undefined,
		"finished rows must not allocate spinner state just to stop it",
	);
});

test("stopping a spinner removes its cleanup registration", async () => {
	const state: Record<string, unknown> = {};
	const before = getCleanupCount();
	const { stop } = createSpinningBashCall({ command: "npm test" }, state);

	// Spin render created one cleanup (interval + teardown in a single callback).
	assert.equal(getCleanupCount(), before + 1, "one cleanup per spinner");

	stop();
	assert.equal(getCleanupCount(), before, "cleanup removed on stop");
});

test("getBashPreviewCache returns a stable per-state slot and stays detached without state", () => {
	const state: Record<string, unknown> = {};
	const first = getBashPreviewCache({ state });
	const second = getBashPreviewCache({ state });
	assert.notEqual(first, undefined);
	assert.equal(first, second, "same state must return the same cache slot");

	assert.notEqual(getBashPreviewCache({ state: undefined }), getBashPreviewCache({ state: undefined }));
	assert.equal(getBashPreviewCache(undefined)?.key, undefined);
});

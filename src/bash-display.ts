import { Text } from "@earendil-works/pi-tui";
import { sanitizeAnsiForThemedOutput, type UntrustedTextSanitizer } from "./ansi-utils.js";
import { extractProgramName } from "./bash-intent.js";
import { registerCleanup, unregisterCleanup } from "./disposable.js";
import { getModalIcons } from "./modal-icons.js";

const BASH_SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
// Elapsed text only changes once per second and ticks invalidate the whole row
// (call + result renderers), so 500ms keeps the spin smooth at a fifth of the churn.
const BASH_SPINNER_INTERVAL_MS = 500;
const BASH_SPINNER_STATE_KEY = "__piToolDisplayBashSpinner";
const BASH_SPINNER_TOOL_CALL_ID_KEY = "__piToolDisplayBashSpinnerToolCallId";
const BASH_SPINNER_FINISHED_KEY = "__piToolDisplayBashSpinnerFinishedMs";
const BASH_PREVIEW_CACHE_KEY = "__piToolDisplayBashPreviewCache";

interface BashCallArgs {
	command?: string;
	commandPrefix?: string;
	description?: string;
	shellPath?: string;
	timeout?: number;
}

interface BashCallRenderTheme {
	fg(color: string, text: string): string;
	bold(text: string): string;
}

interface BashSpinnerState {
	frameIndex: number;
	startedAt?: number;
	timer?: ReturnType<typeof setInterval>;
	cleanup?: () => void;
}

export interface BashPreviewCache {
	key?: string;
	preview?: string;
}

interface BashSpinnerStateCarrier {
	[BASH_SPINNER_STATE_KEY]?: BashSpinnerState;
	[BASH_SPINNER_TOOL_CALL_ID_KEY]?: string;
	[BASH_SPINNER_FINISHED_KEY]?: number;
	[BASH_PREVIEW_CACHE_KEY]?: BashPreviewCache;
}

interface BashCallRenderContextLike {
	executionStarted: boolean;
	isPartial: boolean;
	expanded?: boolean;
	invalidate?: () => void;
	lastComponent?: unknown;
	state?: unknown;
	toolCallId?: string;
	/** Recorded execution time pi provides once the result is final (undefined while partial). */
	durationMs?: number;
}

const spinnerStatesByToolCallId = new Map<string, BashSpinnerState>();
let nextSyntheticToolCallId = 0;

function toStateCarrier(value: unknown): BashSpinnerStateCarrier | undefined {
	if (!value || typeof value !== "object") {
		return undefined;
	}
	return value as BashSpinnerStateCarrier;
}

function getSyntheticToolCallId(carrier: BashSpinnerStateCarrier | undefined): string | undefined {
	if (!carrier) {
		return undefined;
	}

	if (!carrier[BASH_SPINNER_TOOL_CALL_ID_KEY]) {
		carrier[BASH_SPINNER_TOOL_CALL_ID_KEY] = `state:${++nextSyntheticToolCallId}`;
	}
	return carrier[BASH_SPINNER_TOOL_CALL_ID_KEY];
}

function getToolCallId(context: BashCallRenderContextLike): string | undefined {
	if (typeof context.toolCallId === "string" && context.toolCallId.trim().length > 0) {
		return context.toolCallId;
	}
	return getSyntheticToolCallId(toStateCarrier(context.state));
}

function getOrCreateSpinnerState(
	toolCallId: string | undefined,
	carrier: BashSpinnerStateCarrier | undefined,
): BashSpinnerState | undefined {
	if (!toolCallId) {
		return undefined;
	}

	let state = spinnerStatesByToolCallId.get(toolCallId);
	if (!state) {
		state = { frameIndex: 0 };
		spinnerStatesByToolCallId.set(toolCallId, state);
	}
	if (carrier) {
		carrier[BASH_SPINNER_STATE_KEY] = state;
	}
	return state;
}

/** Lookup without creating: finished rows re-render constantly and must not allocate spinner state. */
function getExistingSpinnerState(
	toolCallId: string | undefined,
	carrier: BashSpinnerStateCarrier | undefined,
): BashSpinnerState | undefined {
	if (toolCallId) {
		const state = spinnerStatesByToolCallId.get(toolCallId);
		if (state) {
			return state;
		}
	}
	const carrierState = carrier?.[BASH_SPINNER_STATE_KEY];
	return carrierState ?? undefined;
}

/** Per-row cache slot on the component's render state; the preview string is reused between output updates. */
export function getBashPreviewCache(context: { state?: unknown } | undefined): BashPreviewCache {
	const carrier = toStateCarrier(context?.state);
	if (!carrier) {
		return {};
	}
	const existing = carrier[BASH_PREVIEW_CACHE_KEY];
	if (existing && typeof existing === "object") {
		return existing;
	}
	const cache: BashPreviewCache = {};
	carrier[BASH_PREVIEW_CACHE_KEY] = cache;
	return cache;
}

function stopSpinner(toolCallId: string | undefined, state: BashSpinnerState | undefined): void {
	if (!state) {
		return;
	}

	if (state.cleanup) {
		unregisterCleanup(state.cleanup);
		state.cleanup = undefined;
	}
	if (state.timer) {
		clearInterval(state.timer);
		state.timer = undefined;
	}
	state.frameIndex = 0;
	state.startedAt = undefined;
	if (toolCallId) {
		spinnerStatesByToolCallId.delete(toolCallId);
	}
}

function formatElapsed(elapsedMs: number): string {
	const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
	if (totalSeconds < 60) {
		return `${totalSeconds}s`;
	}

	const totalMinutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	if (totalMinutes < 60) {
		return `${totalMinutes}m ${seconds}s`;
	}

	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	return `${hours}h ${minutes}m`;
}

/** Finished duration for the header suffix: `3.1s` under a minute (matches stock `Took`), then `1m 20s` / `2h 3m`. */
export function formatTookDuration(elapsedMs: number): string {
	const seconds = Math.max(0, elapsedMs) / 1000;
	if (seconds < 60) {
		return `${seconds.toFixed(1)}s`;
	}
	return formatElapsed(Math.floor(seconds) * 1000);
}

function isDefaultShellPath(shellPath: string): boolean {
	const normalized = shellPath.trim().replace(/\\/g, "/").toLowerCase();
	const basename = normalized.split("/").pop() || normalized;
	return basename === "bash" || basename === "cmd.exe";
}

function truncateCommand(command: string, maxChars: number): string {
	if (!Number.isFinite(maxChars) || maxChars <= 0) {
		return command;
	}
	// Collapse line breaks so a long multi-line command stays on one display line.
	const singleLine = command.replace(/\s*\r?\n\s*/g, " ; ");
	if (singleLine.length <= maxChars) {
		return singleLine;
	}
	const cutoff = Math.max(1, maxChars - 1);
	return `${singleLine.slice(0, cutoff)}…`;
}


/** Icon detection is terminal-dependent and constant per process. */
let cachedToolIcon: string | undefined;
function toolIcon(): string {
	cachedToolIcon ??= getModalIcons().tool;
	return cachedToolIcon;
}

const INTENT_COMMENT_PATTERN = /^\s*#\s*intent\s*:\s*(.+?)\s*$/i;
const TOOL_COMMENT_PATTERN = /^\s*#\s*tool\s*:\s*(.+?)\s*$/i;

/**
 * Reads the leading `# intent:` / `# tool:` comment block. Only the first
 * non-blank lines qualify as comments, so an intent can never be mistaken for
 * executable content.
 */
function parseLeadingComments(
	command: string,
): { intent?: string; tool?: string; stripped: string } {
	const lines = command.split("\n");
	const intentLines: string[] = [];
	let tool: string | undefined;
	let consumed = 0;

	for (const line of lines) {
		if (line.trim().length === 0 && consumed === 0) {
			consumed += 1;
			continue;
		}

		const toolMatch = TOOL_COMMENT_PATTERN.exec(line);
		if (toolMatch) {
			tool ??= toolMatch[1];
			consumed += 1;
			continue;
		}

		const intentMatch = INTENT_COMMENT_PATTERN.exec(line);
		if (!intentMatch) {
			break;
		}

		intentLines.push(intentMatch[1]);
		consumed += 1;
	}

	return {
		intent: intentLines.length > 0 ? intentLines.join(" ") : undefined,
		tool,
		stripped: lines.slice(consumed).join("\n").trim(),
	};
}

function resolveIntentDisplay(
	args: BashCallArgs,
	options: BashIntentRenderOptions | undefined,
): { intent: string; tool?: string; strippedCommand?: string } | undefined {
	if (!options || options.intentMode === undefined || options.intentMode === "off") {
		return undefined;
	}

	const command = typeof args.command === "string" ? args.command : "";
	const parsed = parseLeadingComments(command);

	// An explicit `description` argument overrides the comment's intent text, but
	// the `# tool:` label and the stripped command still apply.
	const explicit = typeof args.description === "string" ? args.description.trim() : "";
	const intent = explicit.length > 0 ? explicit : parsed.intent;
	if (intent === undefined) {
		return undefined;
	}

	return { intent, tool: parsed.tool, strippedCommand: parsed.stripped };
}

interface BashIntentRenderOptions {
	intentMode?: "off" | "render" | "render-and-instruct";
	showCommand?: boolean;
}

function buildCommandDisplay(
	args: BashCallArgs,
	maxCommandChars: number | undefined,
	sanitize: UntrustedTextSanitizer,
): string {
	const command =
		typeof args.command === "string" && args.command.trim().length > 0
			? truncateCommand(sanitize(args.command), maxCommandChars ?? 0)
			: "...";
	const prefix =
		typeof args.commandPrefix === "string" && args.commandPrefix.trim().length > 0
			? sanitize(args.commandPrefix.trim())
			: "";
	return prefix ? `${prefix} ${command}` : command;
}

function buildIntentHeader(
	args: BashCallArgs,
	theme: BashCallRenderTheme,
	options?: BashIntentRenderOptions,
	expanded?: boolean,
	sanitize: UntrustedTextSanitizer = sanitizeAnsiForThemedOutput,
): string | undefined {
	const intent = resolveIntentDisplay(args, options);
	if (!intent) {
		return undefined;
	}

	const stripped = sanitize((intent.strippedCommand ?? "").trim());
	// Prefer the agent's own label; otherwise the program is all the command can
	// tell us without guessing.
	const label = sanitize(intent.tool ?? extractProgramName(stripped || args.command || ""));
	const separator = ` ${theme.fg("muted", "·")} `;
	const intentText = theme.fg("accent", sanitize(intent.intent));

	// Without a label the icon stays but the separator goes, so the header never
	// renders a dangling icon-separator.
	const head = label.length > 0
		? `${toolIcon()} ${theme.fg("toolTitle", theme.bold(label))}${separator}${intentText}`
		: `${toolIcon()} ${intentText}`;

	// Expanded: the full command replaces the optional one-line suffix.
	if (expanded) {
		return stripped.length > 0 ? `${head}\n${theme.fg("muted", stripped)}` : head;
	}

	if (options?.showCommand && stripped.length > 0) {
		return `${head}${separator}${theme.fg("muted", stripped.replace(/\s+/g, " "))}`;
	}

	return head;
}

function buildBashCallText(
	args: BashCallArgs,
	theme: BashCallRenderTheme,
	intentOptions?: BashIntentRenderOptions,
	expanded?: boolean,
	spinnerFrame?: string,
	elapsedMs?: number,
	finishedMs?: number,
	maxCommandChars?: number,
	sanitize: UntrustedTextSanitizer = sanitizeAnsiForThemedOutput,
): string {
	const commandDisplay = buildCommandDisplay(args, maxCommandChars, sanitize);
	const intentHeader = buildIntentHeader(args, theme, intentOptions, expanded, sanitize);
	const shellSuffix =
		typeof args.shellPath === "string" &&
		args.shellPath.trim().length > 0 &&
		!isDefaultShellPath(args.shellPath)
			? theme.fg("muted", ` [shell: ${sanitize(args.shellPath)}]`)
			: "";
	const timeoutSuffix = args.timeout
		? theme.fg("muted", ` (timeout ${args.timeout}s)`)
		: "";
	const spinnerPrefix = spinnerFrame ? `${theme.fg("warning", `${spinnerFrame} `)}` : "";
	const elapsedSuffix = spinnerFrame && elapsedMs !== undefined
		? theme.fg("muted", ` · ${formatElapsed(elapsedMs)}`)
		: finishedMs !== undefined
			? theme.fg("muted", ` · took ${formatTookDuration(finishedMs)}`)
			: "";

	const prompt = intentHeader ?? `${theme.fg("toolTitle", theme.bold("$"))} ${theme.fg("accent", commandDisplay)}`;
	// Suffixes (shell/timeout/elapsed) belong on the header line, before the
	// expanded command body appended by buildIntentHeader.
	const [head, ...rest] = prompt.split("\n");
	const tail = rest.length > 0 ? `\n${rest.join("\n")}` : "";
	return `${spinnerPrefix}${head}${shellSuffix}${timeoutSuffix}${elapsedSuffix}${tail}`;
}

export function renderBashCall(
	args: BashCallArgs,
	theme: BashCallRenderTheme,
	context: BashCallRenderContextLike,
	maxCommandChars?: number,
	intentOptions?: BashIntentRenderOptions,
	sanitize: UntrustedTextSanitizer = sanitizeAnsiForThemedOutput,
): Text {
	const text = context.lastComponent instanceof Text ? context.lastComponent : new Text("", 0, 0);
	const carrier = toStateCarrier(context.state);
	const toolCallId = getToolCallId(context);
	const shouldSpin = context.executionStarted && context.isPartial;

	if (!shouldSpin) {
		// Capture before stopSpinner clears startedAt. Order: pi's monotonic durationMs (the only
		// source on reloaded sessions), the frozen fallback from an earlier final render, the clock.
		const spinnerState = getExistingSpinnerState(toolCallId, carrier);
		const finishedMs = context.durationMs ??
			carrier?.[BASH_SPINNER_FINISHED_KEY] ??
			(spinnerState?.startedAt !== undefined ? Date.now() - spinnerState.startedAt : undefined);
		if (carrier !== undefined && finishedMs !== undefined) {
			carrier[BASH_SPINNER_FINISHED_KEY] = finishedMs;
		}
		if (spinnerState) {
			stopSpinner(toolCallId, spinnerState);
		}
		text.setText(
			buildBashCallText(
				args,
				theme,
				intentOptions,
				context.expanded === true,
				undefined,
				undefined,
				finishedMs,
				maxCommandChars,
				sanitize,
			),
		);
		return text;
	}

	const spinnerState = getOrCreateSpinnerState(toolCallId, carrier);
	if (spinnerState) {
		spinnerState.startedAt ??= Date.now();
		if (!spinnerState.timer && typeof context.invalidate === "function") {
			const timer = setInterval(() => {
				spinnerState.frameIndex = (spinnerState.frameIndex + 1) % BASH_SPINNER_FRAMES.length;
				text.setText(
					buildBashCallText(
						args,
						theme,
						intentOptions,
						context.expanded === true,
						BASH_SPINNER_FRAMES[spinnerState.frameIndex],
						Date.now() - (spinnerState.startedAt ?? Date.now()),
						undefined,
						maxCommandChars,
						sanitize,
					),
				);
				context.invalidate?.();
			}, BASH_SPINNER_INTERVAL_MS);
			spinnerState.timer = timer;
			// One cleanup owns both the interval and the state teardown, and removes
			// itself on stop so finished commands do not accumulate dead callbacks.
			const cleanup = () => {
				if (spinnerStatesByToolCallId.get(toolCallId || "") === spinnerState) {
					stopSpinner(toolCallId, spinnerState);
				}
			};
			spinnerState.cleanup = cleanup;
			registerCleanup(cleanup);
		}
	}

	const spinnerFrame = spinnerState ? BASH_SPINNER_FRAMES[spinnerState.frameIndex] : undefined;
	const elapsedMs = spinnerState?.startedAt !== undefined
		? Date.now() - spinnerState.startedAt
		: undefined;
	text.setText(buildBashCallText(args, theme, intentOptions, context.expanded === true, spinnerFrame, elapsedMs, undefined, maxCommandChars, sanitize));
	return text;
}

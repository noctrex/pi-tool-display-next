/**
 * Hint and duration formatting shared by every tool renderer: expand/collapse
 * hints, truncation notices, and the Elapsed/Took duration suffixes.
 *
 * All theme parameters are structural (`fg` only), so callers can pass the
 * full render theme without this module depending on it.
 */
import { DEFAULT_MAX_BYTES, formatSize, keyText } from "@earendil-works/pi-coding-agent";
import type { Keybinding } from "@earendil-works/pi-tui";
import type { UntrustedTextSanitizer } from "./ansi-utils.js";
import { sanitizeAnsiForThemedOutput } from "./ansi-utils.js";
import { pluralize } from "./render-utils.js";

export type KeyHintFormatter = (keybinding: Keybinding, description: string) => string;

export interface HintTheme {
	fg(color: string, text: string): string;
}

/**
 * Fallback when the render context carries no injected formatter. Plain text on
 * purpose: pi always injects its styled formatter through the render context,
 * so this only serves direct calls (unit tests, standalone imports) where the
 * keybinding registry may be uninitialized — `ctrl+o` is the documented default.
 */
export function safeKeyHint(keybinding: Keybinding, description: string): string {
	return `${keyText(keybinding) || "ctrl+o"} ${description}`.trim();
}

/** The injected formatter sees the host keymap; `safeKeyHint` only sees this package's copy. */
export function resolveKeyHint(context: { keyHint?: KeyHintFormatter } | undefined): KeyHintFormatter {
	return context?.keyHint ?? safeKeyHint;
}

export function formatExpandHint(theme: HintTheme, formatHint: KeyHintFormatter = safeKeyHint): string {
	return theme.fg("muted", " • ") + formatHint("app.tools.expand", "to expand");
}

export function formatTruncationHint(
	remaining: number,
	expanded: boolean,
	theme: HintTheme,
	formatHint: KeyHintFormatter = safeKeyHint,
): string {
	if (remaining <= 0) {
		return "";
	}
	const hint = expanded ? "" : ` • ${formatHint("app.tools.expand", "to expand")}`;
	return `\n${theme.fg("muted", `... (${remaining} more ${pluralize(remaining, "line")}${hint})`)}`;
}

/** Live elapsed for the bash header suffix: whole seconds, then `1m 20s` / `2h 3m`. */
export function formatElapsed(elapsedMs: number): string {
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

/** Finished duration: `3.1s` under a minute (matches stock `Took`), then `1m 20s` / `2h 3m`. */
export function formatTookDuration(elapsedMs: number): string {
	const seconds = Math.max(0, elapsedMs) / 1000;
	if (seconds < 60) {
		return `${seconds.toFixed(1)}s`;
	}
	return formatElapsed(Math.floor(seconds) * 1000);
}

export interface BashTruncationDetails {
	truncation?: {
		truncated?: boolean;
		truncatedBy?: "lines" | "bytes" | null;
		totalLines?: number;
		outputLines?: number;
		maxBytes?: number;
	};
	fullOutputPath?: string;
	fullOutputError?: string;
}

/** Bash warning block: how much output survived plus where the full output went. */
export function formatBashTruncationHints(
	details: BashTruncationDetails | undefined,
	theme: HintTheme,
	sanitize: UntrustedTextSanitizer = sanitizeAnsiForThemedOutput,
): string {
	if (!details) {
		return "";
	}

	const hints: string[] = [];
	const truncation = details.truncation;
	if (truncation?.truncated) {
		// Counts mirror the stock bash renderer: which limit was hit and how much survived.
		hints.push(
			truncation.truncatedBy === "bytes"
				? `${truncation.outputLines} lines shown (${formatSize(truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit)`
				: `showing ${truncation.outputLines} of ${truncation.totalLines} lines`,
		);
	}
	if (details.fullOutputPath) {
		hints.push(`full output: ${sanitize(details.fullOutputPath)}`);
	} else if (details.fullOutputError) {
		hints.push(`could not save full output: ${sanitize(details.fullOutputError)}`);
	}
	if (hints.length === 0) {
		return "";
	}
	return `\n${theme.fg("warning", `(${hints.join(" • ")})`)}`;
}

export interface SearchTruncationDetails {
	matchLimitReached?: number;
	truncation?: {
		truncated?: boolean;
		maxBytes?: number;
	};
	linesTruncated?: boolean;
}

/** Search summary suffix: the concrete limits that truncated grep/find/ls output. */
export function truncationHint(details: SearchTruncationDetails | undefined): string {
	const parts: string[] = [];
	if (details?.matchLimitReached) {
		parts.push(`${details.matchLimitReached} match limit`);
	}
	const truncation = details?.truncation;
	if (truncation?.truncated) {
		parts.push(`${formatSize(truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit`);
	}
	if (details?.linesTruncated) {
		parts.push("some lines truncated");
	}
	return parts.length > 0 ? ` • truncated: ${parts.join(", ")}` : "";
}

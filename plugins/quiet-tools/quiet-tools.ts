// quiet-tools — compact the omp transcript
// version: v1
//
/**
 * @fileoverview Collapse omp tool-call blocks in the TUI.
 *
 * Every tool call normally renders as a multi-row framed box (title + full
 * output). This extension collapses each block to a single summary row so the
 * transcript reads as prose plus one line per tool call. Thinking blocks are
 * handled natively (setting `hideThinkingBlock`, `--hide-thinking`, Ctrl+T).
 *
 * Modes (`/quiet`, persisted in `<agent-dir>/quiet-tools.json`):
 *   compact  one summary row per tool block (default)
 *   hidden   nothing at all
 *   off      native rendering
 *
 * Ctrl+O (the host's "expand tools") always wins: while tools are expanded the
 * blocks render natively, so full output is one keypress away.
 *
 * Use the host's transcript presenter when available, or the older host's
 * tool component when it still exposes the prototype.
 *
 * The presenter requires the host's opt-in setting; this extension only
 * reads it and persists its own mode separately.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent/extensibility/extensions/types";

// ── Types ─────────────────────────────────────────────────────────────────────

type QuietMode = "compact" | "hidden" | "off";

interface BlockState {
	/** A result (partial or final) arrived — the block is no longer pending. */
	hasResult: boolean;
	/** The latest result reported an error. */
	isError: boolean;
}

interface QuietState {
	mode: QuietMode;
	/** Host prototypes already wrapped (guards against a double load). */
	patched: WeakSet<object>;
	/** Per-block flags keyed by host component instance. */
	blocks: WeakMap<object, BlockState>;
	/** Reads the host's live tool-expansion state; false until a ctx is seen. */
	expanded: () => boolean;
	configPath: string;
}

interface ToolResult {
	content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
	details?: unknown;
	isError?: boolean;
}

/** The host component members this extension wraps. */
interface ToolBlockPrototype {
	render(this: object, width: number): string[];
	updateResult(this: object, result: ToolResult, isPartial?: boolean, toolCallId?: string): void;
}

// ── Constants ─────────────────────────────────────────────────────────────────

const MODES: readonly QuietMode[] = ["compact", "hidden", "off"];
const DEFAULT_MODE: QuietMode = "compact";
const CONFIG_BASENAME = "quiet-tools.json";
const STATE_KEY = Symbol.for("omp.quiet-tools.state");

/** Whitespace plus box-drawing glyphs: the framing a compact row must shed. */
const FRAME_CHARS = "|│─╭╮╰╯├┤┌┐└┘┬┴┼╌┄┈";

// ── ANSI-aware line scanning ──────────────────────────────────────────────────

/** Length of the escape sequence starting at `i`, or 0 when `line[i]` is text. */
function escapeLengthAt(line: string, i: number): number {
	if (line.charCodeAt(i) !== 0x1b) return 0;
	const next = line[i + 1];
	if (next === "[") {
		let j = i + 2;
		while (j < line.length) {
			const ch = line[j];
			if (ch === undefined || (!(ch >= "0" && ch <= "9") && ch !== ";" && ch !== "?")) break;
			j += 1;
		}
		return j < line.length ? j + 1 - i : line.length - i;
	}
	if (next === "]") {
		let j = i + 2;
		while (j < line.length && line[j] !== "\u0007" && !(line[j] === "\u001b" && line[j + 1] === "\\")) j += 1;
		return line[j] === "\u0007" ? j + 1 - i : Math.min(line.length, j + 2) - i;
	}
	return 0;
}

/**
 * Split a rendered row into its visible text plus the raw offset of each
 * visible column. Offsets are what make it safe to slice styled output: cutting
 * on a visible boundary never lands inside an escape sequence, and the caller
 * re-asserts default attributes instead of inheriting a dropped border color.
 */
function scanVisible(line: string): { text: string; offsets: number[] } {
	const offsets: number[] = [];
	let text = "";
	let i = 0;
	while (i < line.length) {
		const escape = escapeLengthAt(line, i);
		if (escape > 0) {
			i += escape;
			continue;
		}
		offsets.push(i);
		text += line[i];
		i += 1;
	}
	offsets.push(line.length);
	return { text, offsets };
}

/** Leading glyph telling the reader whether the call is pending or failed. */
function blockMarker(state: BlockState | undefined): string {
	if (state?.isError) return "\u001b[31m✗\u001b[0m ";
	if (state && !state.hasResult) return "\u001b[2m…\u001b[0m ";
	return "";
}

/**
 * Reduce a rendered tool block to its single most informative row.
 *
 * Framed blocks put the title on the first non-frame row (bash leaves the box
 * top edge empty and puts the command on the next row), so the rule is: first
 * row with content outside the frame, trimmed of leading/trailing frame glyphs.
 */
function compactLines(lines: readonly string[], state: BlockState | undefined): string[] {
	for (const raw of lines) {
		const { text, offsets } = scanVisible(raw);
		let start = -1;
		for (let i = 0; i < text.length; i += 1) {
			const ch = text[i];
			if (ch !== undefined && !FRAME_CHARS.includes(ch) && !/\s/.test(ch)) {
				start = i;
				break;
			}
		}
		if (start < 0) continue; // blank or frame-only row

		let end = start;
		for (let i = text.length - 1; i > start; i -= 1) {
			const ch = text[i];
			if (ch !== undefined && !FRAME_CHARS.includes(ch) && !/\s/.test(ch)) {
				end = i;
				break;
			}
		}
		const from = offsets[start] ?? 0;
		const to = offsets[end + 1] ?? raw.length;
		return [`${blockMarker(state)}\u001b[0m${raw.slice(from, to)}`];
	}
	return [];
}

// ── State ────────────────────────────────────────────────────────────────────

function isQuietMode(value: unknown): value is QuietMode {
	return typeof value === "string" && (MODES as readonly string[]).includes(value);
}

function readConfigMode(configPath: string): QuietMode {
	try {
		const parsed: unknown = JSON.parse(readFileSync(configPath, "utf8"));
		// Narrow the parsed blob with a check rather than trusting a cast.
		const mode = parsed && typeof parsed === "object" && "mode" in parsed ? parsed.mode : undefined;
		if (isQuietMode(mode)) return mode;
	} catch {
		// Missing or malformed config: fall through to the default.
	}
	return DEFAULT_MODE;
}

function writeConfigMode(configPath: string, mode: QuietMode): void {
	try {
		mkdirSync(dirname(configPath), { recursive: true });
		writeFileSync(configPath, `${JSON.stringify({ mode }, null, 2)}\n`, "utf8");
	} catch {
		// Read-only agent dir: keep the in-memory mode for this session.
	}
}

/** One shared state per process: a second copy of this file must not re-patch. */
function quietState(configPath: string): QuietState {
	const host = globalThis as unknown as Record<symbol, QuietState | undefined>;
	const existing = host[STATE_KEY];
	if (existing) return existing;
	const created: QuietState = {
		mode: readConfigMode(configPath),
		patched: new WeakSet(),
		blocks: new WeakMap(),
		expanded: () => false,
		configPath,
	};
	host[STATE_KEY] = created;
	return created;
}

// ── Extension ────────────────────────────────────────────────────────────────

export default function quietTools(api: ExtensionAPI): void {
	const host = api.pi as typeof api.pi & { ToolExecutionComponent?: { prototype?: ToolBlockPrototype } };
	const state = quietState(join(host.getAgentDir(), CONFIG_BASENAME));

	const blockState = (block: object): BlockState => {
		let entry = state.blocks.get(block);
		if (!entry) {
			entry = { hasResult: false, isError: false };
			state.blocks.set(block, entry);
		}
		return entry;
	};

	const patchToolBlocks = (target: ToolBlockPrototype): void => {
		if (state.patched.has(target)) return;
		const renderToolBlock = target.render;
		const updateToolBlockResult = target.updateResult;

		target.render = function render(this: object, width: number): string[] {
			const lines = renderToolBlock.call(this, width);
			if (state.mode === "off" || state.expanded()) return lines;
			if (state.mode === "hidden") return [];
			try {
				return compactLines(lines, blockState(this));
			} catch (error) {
				api.logger.warn("quiet-tools: compact render failed", { error: String(error) });
				return lines;
			}
		};

		target.updateResult = function updateResult(
			this: object,
			result: ToolResult,
			isPartial?: boolean,
			toolCallId?: string,
		): void {
			const entry = blockState(this);
			entry.hasResult = true;
			entry.isError = result?.isError === true;
			updateToolBlockResult.call(this, result, isPartial, toolCallId);
		};
		state.patched.add(target);
	};

	/** Track the host's expansion state so Ctrl+O can always show full output. */
	const bindUi = (ctx: ExtensionCommandContext): void => {
		state.expanded = () => {
			try {
				return ctx.ui.getToolsExpanded();
			} catch {
				return false;
			}
		};
	};

	const presenting = typeof api.registerTranscriptPresenter === "function";
	const presentedIds = new Set<string>();
	let legacy = false;
	if (presenting) {
		api.registerTranscriptPresenter(block => {
			if (block.type !== "toolCall") return undefined;
			presentedIds.add(block.id);
			return state.mode === "off" ? undefined : state.mode;
		});
		api.on("session_clear", () => presentedIds.clear());
		api.on("session_switch", event => {
			if (event.reason === "new") presentedIds.clear();
		});
	} else {
		const target = host.ToolExecutionComponent?.prototype;
		if (typeof target?.render === "function" && typeof target.updateResult === "function") {
			try {
				patchToolBlocks(target);
				legacy = true;
			} catch (error) {
				api.logger.error("quiet-tools: unable to patch tool rendering", { error: String(error) });
			}
		}
	}

	if (legacy) {
		// Capture the live UI context so Ctrl+O can always override the legacy patch.
		api.on("session_start", (_event, ctx) => {
			bindUi(ctx);
		});
		api.on("before_agent_start", (_event, ctx) => {
			bindUi(ctx);
		});
	}

	const presentersEnabled = (): boolean => host.cfgExtensionTranscriptPresenters?.get(host.settings) === true;
	const reportMode = (ctx: ExtensionCommandContext): void => {
		if (presenting && !presentersEnabled()) {
			ctx.ui.notify(
				`Tool blocks: ${state.mode} (configured; inactive). Enable Tools → Extensions → Extension Transcript Presenters (extensionRenderers.transcriptPresenters).`,
				"warning",
			);
		} else {
			ctx.ui.notify(`Tool blocks: ${state.mode}`, "info");
		}
	};
	const applyMode = (mode: QuietMode, ctx: ExtensionCommandContext): void => {
		const changed = state.mode !== mode;
		state.mode = mode;
		writeConfigMode(state.configPath, mode);
		if (presenting) {
			if (changed && presentersEnabled()) ctx.ui.refreshTranscript([...presentedIds]);
		} else {
			// The legacy UI needs a full replay to change rows already committed to scrollback.
			bindUi(ctx);
			ctx.ui.setToolsExpanded(ctx.ui.getToolsExpanded());
		}
		reportMode(ctx);
	};

	const usage = `Usage: /quiet [${MODES.join(" | ")}] — no argument cycles`;

	api.registerCommand("quiet", {
		description: "Compact or hide tool-call blocks (compact | hidden | off)",
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			if (!presenting && !legacy) {
				ctx.ui.notify(
					`Tool blocks: ${state.mode} (configured; unsupported on this omp version). Upgrade omp and enable Extension Transcript Presenters in Settings → Tools → Extensions.`,
					"warning",
				);
				return;
			}
			const requested = args.trim().toLowerCase();
			if (!requested) {
				applyMode(MODES[(MODES.indexOf(state.mode) + 1) % MODES.length] ?? DEFAULT_MODE, ctx);
				return;
			}
			if (requested === "status") {
				reportMode(ctx);
				return;
			}
			const normalized = requested === "full" || requested === "native" ? "off" : requested;
			if (!isQuietMode(normalized)) {
				ctx.ui.notify(usage, "warning");
				return;
			}
			applyMode(normalized, ctx);
		},
	});
}

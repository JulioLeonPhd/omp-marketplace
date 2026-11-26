import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, test } from "bun:test";
import quietTools from "./quiet-tools";

const stateKey = Symbol.for("omp.quiet-tools.state");
const globals = globalThis as unknown as Record<symbol, unknown>;
const nativeRows = ["╭───────────╮", "│ bash date │", "│ result   │", "╰───────────╯"];
let agentDir: string;
let configPath: string;
let previousState: PropertyDescriptor | undefined;

beforeEach(() => {
	// The extension shares state across reloads in one process; each fixture is a separate host.
	previousState = Object.getOwnPropertyDescriptor(globals, stateKey);
	delete globals[stateKey];
	agentDir = mkdtempSync(join(tmpdir(), "quiet-tools-test-"));
	configPath = join(agentDir, "quiet-tools.json");
});

afterEach(() => {
	delete globals[stateKey];
	if (previousState) Object.defineProperty(globals, stateKey, previousState);
	rmSync(agentDir, { recursive: true, force: true });
});

function toolCall(id: string, toolName: string) {
	return { type: "toolCall" as const, id, toolName, args: {}, isError: false, isPartial: false };
}

type Block = ReturnType<typeof toolCall> | { type: "message"; id: string; message: object };
type Presenter = (block: Block) => unknown;

function host(kind: "presenter" | "legacy" | "unsupported", presentersEnabled = true) {
	class ToolExecutionComponent {
		render(_width: number) {
			return nativeRows;
		}
		updateResult(_result: { content: unknown[]; isError?: boolean }) {}
	}

	let expanded = false;
	let presenter: Presenter | undefined;
	const blocks = new Map<string, Block>();
	const display = new Map<string, unknown>();
	const legacyBlock = new ToolExecutionComponent();
	const notifications: string[] = [];
	const settings = Object.freeze({});

	function repaint(block: Block) {
		const presentation = presentersEnabled ? presenter?.(block) : undefined;
		display.set(block.id, expanded ? "full" : (presentation ?? (block.type === "toolCall" ? "full" : "downstream")));
	}

	const ctx = {
		hasUI: true,
		ui: {
			notify: (message: string) => notifications.push(message),
			getToolsExpanded: () => expanded,
			setToolsExpanded(value: boolean) {
				if (kind === "presenter" && expanded === value) return;
				expanded = value;
				for (const block of blocks.values()) repaint(block);
				legacyRows = legacyBlock.render(80);
			},
			...(kind === "presenter" && {
				refreshTranscript(ids: readonly string[]) {
					for (const id of ids) {
						const block = blocks.get(id);
						if (block) repaint(block);
					}
				},
			}),
		},
	};
	const events = new Map<string, (_event: unknown, context: typeof ctx) => unknown>();
	const commands = new Map<string, { handler: (args: string, context: typeof ctx) => Promise<void> }>();

	quietTools({
		pi: {
			getAgentDir: () => agentDir,
			...(kind === "legacy" && { ToolExecutionComponent }),
			...(kind === "presenter" && {
				settings,
				cfgExtensionTranscriptPresenters: {
					get(actual: unknown) {
						assert.equal(actual, settings);
						return presentersEnabled;
					},
				},
			}),
		},
		logger: { error() {}, warn() {} },
		on: (name: string, handler: (_event: unknown, context: typeof ctx) => unknown) => events.set(name, handler),
		registerCommand: (name: string, command: { handler: (args: string, context: typeof ctx) => Promise<void> }) =>
			commands.set(name, command),
		...(kind === "presenter" && {
			registerTranscriptPresenter(callback: Presenter) {
				presenter = callback;
				return () => { presenter = undefined; };
			},
		}),
	} as unknown as Parameters<typeof quietTools>[0]);

	let legacyRows = legacyBlock.render(80);
	events.get("session_start")?.({ type: "session_start" }, ctx);
	const quiet = commands.get("quiet");
	assert.ok(quiet, "/quiet must remain available even without a renderer");
	return {
		quiet: (args: string) => quiet.handler(args, ctx),
		notifications,
		display,
		addBlock(block: Block) {
			blocks.set(block.id, block);
			repaint(block);
		},
		expand: ctx.ui.setToolsExpanded,
		get legacyRows() { return legacyRows.map(stripVTControlCharacters); },
	};
}

test("presenter host redraws existing tool calls on /quiet without changing their expansion", async () => {
	const ui = host("presenter");
	ui.addBlock(toolCall("builtin", "bash"));
	ui.addBlock(toolCall("external", "mcp_search"));
	ui.addBlock({ type: "message", id: "message", message: { role: "custom" } });
	assert.equal(ui.display.get("builtin"), "compact");
	assert.equal(ui.display.get("external"), "compact");

	await ui.quiet("");
	assert.match(ui.notifications.at(-1) ?? "", /hidden/i);
	assert.equal(ui.display.get("builtin"), "hidden");
	assert.equal(ui.display.get("external"), "hidden");
	assert.equal(ui.display.get("message"), "downstream");
	assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), { mode: "hidden" });

	ui.expand(true);
	await ui.quiet("compact");
	assert.equal(ui.display.get("builtin"), "full");
	ui.expand(false);
	assert.equal(ui.display.get("builtin"), "compact");

	await ui.quiet("off");
	assert.equal(ui.display.get("builtin"), "full");
	ui.addBlock(toolCall("arrived-while-off", "read"));
	await ui.quiet("hidden");
	assert.equal(ui.display.get("arrived-while-off"), "hidden");
});

test("legacy host loads the saved mode and preserves native output when expanded or off", async () => {
	writeFileSync(configPath, JSON.stringify({ mode: "hidden" }));
	const ui = host("legacy");
	assert.deepEqual(ui.legacyRows, []);

	await ui.quiet("compact");
	assert.equal(ui.legacyRows.length, 1);
	assert.match(ui.legacyRows[0] ?? "", /bash date$/);
	ui.expand(true);
	assert.deepEqual(ui.legacyRows, nativeRows);
	ui.expand(false);
	assert.equal(ui.legacyRows.length, 1);

	await ui.quiet("off");
	assert.deepEqual(ui.legacyRows, nativeRows);
	assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), { mode: "off" });
});

test("disabled presenters leave native output and /quiet status explains how to enable them", async () => {
	const ui = host("presenter", false);
	ui.addBlock(toolCall("builtin", "bash"));
	await ui.quiet("status");
	assert.match(ui.notifications.at(-1) ?? "", /extensionRenderers\.transcriptPresenters/);
	assert.equal(ui.display.get("builtin"), "full");
});

test("host without either renderer gives an explicit unsupported notice from /quiet", async () => {
	const ui = host("unsupported");
	await ui.quiet("hidden");
	assert.match(ui.notifications.at(-1) ?? "", /unsupported|not supported/i);
	assert.deepEqual(ui.legacyRows, nativeRows);
});

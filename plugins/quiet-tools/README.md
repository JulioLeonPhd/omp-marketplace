# quiet-tools

Collapse omp tool-call blocks in the TUI.

Every tool call normally renders as a multi-row framed box (title + full output). This extension collapses each block to a single summary row, so the transcript reads as prose plus one line per tool call. Thinking blocks are unrelated — handle those natively with `hideThinkingBlock`, `--hide-thinking`, or Ctrl+T.

## Install

```sh
omp plugin marketplace add cat0825/omp-marketplace
omp plugin install quiet-tools@cat0825
```

Extension modules load at startup, so start a new session afterwards.

## Usage

| Command | Effect |
|---|---|
| `/quiet compact` | one summary row per tool block (default) |
| `/quiet hidden` | nothing at all |
| `/quiet off` | native rendering (`full` and `native` are accepted aliases) |
| `/quiet status` | report the current mode |
| `/quiet` | cycle compact → hidden → off |

The mode is persisted in `<agent-dir>/quiet-tools.json` (default `~/.omp/agent/quiet-tools.json`) and read at process start.

Pending calls render with a `…` marker, finished calls with `$`, failures with `✗` — the marker is the only lifecycle signal left once the box is gone.

Ctrl+O (the host's "expand tools" toggle) always wins: while tools are expanded, blocks render natively, so full output is one keypress away.

## Why a prototype patch

omp exposes no tool-render hook to extensions (`registerAssistantThinkingRenderer` appends after the original thinking text; `registerMessageRenderer` only covers custom message entries), and the `toolRenderers` registry is not part of the public barrel. The host injects its live module namespace as `api.pi`, so `pi.pi.ToolExecutionComponent` is the exact class the transcript instantiates — wrapping its `render` catches every tool block (built-in and MCP alike) with no tool-name conflicts.

The patch is applied once per process (guarded by `Symbol.for("omp.quiet-tools.state")`), so two copies of the file cannot double-patch. If the host's component shape ever changes, rendering falls back to native lines and `api.logger.warn` records `quiet-tools: compact render failed`.

`updateResult` is wrapped alongside `render` purely to learn whether a block holds a result and whether that result is an error — the frame and the pass-through path are the host's.

## Caveats

- `/quiet` with no argument cycles, and one of the stops is `hidden` — a stray keypress can leave the transcript fully hidden. Use `/quiet compact` explicitly, and remember Ctrl+O still works.
- Rows already committed to the transcript keep their old height, so applying a mode replays the transcript via the host's own expand toggle (a full clear + replay) to make history match the new mode.
- Hiding tool blocks hides real output. Keep `/quiet status` in mind when diagnosing a session.

## License

MIT

# quiet-tools

Collapse omp tool-call blocks in the TUI.

Every tool call normally renders as a multi-row framed box (title + full output). This extension collapses each block to a single summary row, so the transcript reads as prose plus one line per tool call. Thinking blocks are unrelated — handle those natively with `hideThinkingBlock`, `--hide-thinking`, or Ctrl+T.

## Install

```sh
omp plugin marketplace add cat0825/omp-marketplace
omp plugin install quiet-tools@cat0825
```

Extension modules load at startup, so start a new session afterwards.

On OMP versions with transcript presenters (such as 19.2.x):

1. Run `/settings` inside OMP.
2. Open **Tools → Extensions** and set **Extension Transcript Presenters** to `true`.
3. Close Settings and run `/quiet status` to confirm the mode is active.

Older versions using the legacy renderer do not need this setting.

## Usage

| Command | Effect |
|---|---|
| `/quiet compact` | one summary row per tool block (default) |
| `/quiet hidden` | nothing at all |
| `/quiet off` | native rendering (`full` and `native` are accepted aliases) |
| `/quiet status` | report the configured mode and warn if rendering is unavailable |
| `/quiet` | cycle compact → hidden → off |

The mode is persisted in `<agent-dir>/quiet-tools.json` (default `~/.omp/agent/quiet-tools.json`) and read at process start.

The legacy renderer marks pending calls with `…`, finished calls with `$`, and failures with `✗`. On newer hosts, compact mode uses omp's own one-row summary.

Ctrl+O (the host's "expand tools" toggle) always wins: while tools are expanded, blocks render natively, so full output is one keypress away.

## Host compatibility

The **Extension Transcript Presenters** setting (`extensionRenderers.transcriptPresenters`) defaults to off. `/quiet` still saves your chosen mode while the setting is off and reports that the mode is inactive. Enabling the setting applies the saved mode to existing blocks as well as new ones.

Presenters affect only the main transcript, not subagent transcripts or transcript replay overlays. Expanded tool blocks remain native.

Older hosts that expose `ToolExecutionComponent` use the legacy prototype patch without the host opt-in. If neither renderer is available, `/quiet` still reports the configured mode and tells you how to restore support without changing your saved mode.

## Caveats

- `/quiet` with no argument cycles, and one of the stops is `hidden` — a stray keypress can leave the transcript fully hidden. Use `/quiet compact` explicitly, and remember Ctrl+O still works.
- Mode changes redraw existing tool blocks, replaying scrollback when needed.
- Hiding tool blocks hides real output. Keep `/quiet status` in mind when diagnosing a session.

## License

MIT

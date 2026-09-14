# cat0825

Oh My Pi (`omp`) plugin marketplace for [@cat0825](https://github.com/cat0825).

```sh
omp plugin marketplace add cat0825/omp-marketplace
omp plugin discover cat0825
omp plugin install quiet-tools@cat0825
```

Restart the session (or `/reload-plugins` for skills/commands) after installing — extension modules are loaded at startup.

## Plugins

| Plugin | Surface | Description |
|---|---|---|
| `quiet-tools` | extension | `/quiet [compact \| hidden \| off]` — collapse every tool-call block to one summary row; Ctrl+O always restores native output |

### quiet-tools

```sh
omp plugin install quiet-tools@cat0825
```

Every tool call in the omp transcript normally renders as a framed multi-row box (title plus full output). `quiet-tools` patches the host's `ToolExecutionComponent` so each block renders as a single row instead — the transcript reads as prose plus one line per tool call.

| Mode | Behaviour |
|---|---|
| `compact` | one summary row per tool block (default) |
| `hidden` | tool blocks render nothing at all |
| `off` | native rendering |

`/quiet status` reports the current mode; `/quiet` with no argument cycles compact → hidden → off. The mode persists in `<agent-dir>/quiet-tools.json`. Ctrl+O (the host's expand-tools toggle) always wins, so full output stays one keypress away.

Details and caveats: [`plugins/quiet-tools/README.md`](plugins/quiet-tools/README.md).

## Layout

```
.omp-plugin/marketplace.json      # catalog
plugins/<name>/                   # plugin root (metadata.pluginRoot)
  .omp-plugin/plugin.json         # plugin manifest
  package.json                    # omp.extensions entry points
```

## License

MIT

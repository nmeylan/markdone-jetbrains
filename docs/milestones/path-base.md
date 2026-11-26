# File path base — milestone notes

## New `link` kind `path` (protocol 2.9)

- Change: the page `link` message gets the kind `path`. The page sends it for a Ctrl/Cmd-click
  on a file path in inline code (`.md-path`). A Markdown link keeps the kind `relative`.
- Reason: the IDE must know which click it gets, because a setting will choose the base of
  inline-code paths (the `.md` file directory or the project root). Markdown links stay
  relative to the `.md` file.
- No new bridge function and no new `command` name. The IDE accepts the kind in the same
  strict parser (allowlist of kinds) and resolves it with the same path rules as `relative`.
- Protocol version: 2.8 -> 2.9 (`protocol/PROTOCOL.md`).

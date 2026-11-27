# Table editing — milestone notes

## New `tableAction` values and `target` field (protocol 2.11)

- Change: the page `tableAction` command accepts four new `action` values: `sortAscending`,
  `sortDescending`, `sortToggle` and `moveColumn`. It gets an optional `target` field (0-based
  column index), present for `moveColumn` only and required there.
- Reason: sort the body rows by a column and move a column by dragging its header cell. The IDE
  applies both as one write command (one undo step), like the other table actions.
- No new bridge function and no new `command` name. The IDE accepts the values in the same
  strict parser (allowlist of actions, exact key set, `target` a non-negative integer).
- The Edit-mode table context menu gets "Sort Ascending" and "Sort Descending". `sortToggle` and
  `moveColumn` have no menu entry.
- Protocol version: 2.10 -> 2.11 (`protocol/PROTOCOL.md`).

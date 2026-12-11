# Changelog

## 1.10.0
- Edit mode: switching between Markdown tabs keeps the scroll position, and the switch is faster.

## 1.0.9
- Edit mode: new setting "Line numbers" (Off, Absolute, Relative to the caret line).
- Edit mode: the line numbers show next to the text, with the caret line number in its own color.

## 1.0.8
- Fix virtual rendering with large table
## 1.0.7

- Edit mode: the table cell popup opens as wide as the cell and can be resized with the handle at its
  bottom right corner.
- Compatibility: no more use of an IntelliJ API that is deprecated in newer IDE versions.
- Edit mode: word moves (Ctrl+Left/Right) use the IntelliJ default caret stops (stop at the end of a
  word going right, at the start going left); the IDE "Caret movement" option no longer applies to
  the page.
- Vim: a yank also copies the text to the system clipboard, as with IdeaVim's `clipboard=unnamed`.

## 1.0.6

- Edit mode: in the table cell popup, Enter adds a line break. OK writes the cell.

## 1.0.5

- Notes: a list of your quotes (">" lines) at the top right; a click goes to the note. It can be
  turned off in the settings.
- Notes: a quote that starts with l12, rl-3 or rl+3 colours the lines it refers to (colour in the CSS
  variables dialog, can be turned off in the settings).
- Edit mode: a click on a table cell opens a larger text field below the cell. Shift+Enter adds a line
  break; OK or Enter writes the cell in one step, Escape or a click outside cancels. The option "Edit
  table cells in a popup" (on by default) turns this off to edit the text in the cell itself.
  The format palette and the wrap characters also work on the text in this field.
- Edit mode follows your IDE keymap for caret moves, selection (word, line, page, document), extend/shrink
  selection, duplicate, delete, join and move lines. For example, Cmd+Shift+Left/Right on macOS selects to
  the line start/end. A setting turns this off.
- HTML: text colors with `<span style="color: …; background-color: …">` and `<font color="…">`, inline,
  in table cells and in HTML blocks.
- Edit mode: typing `*`, `_`, `~`, `` ` `` or `$` with text selected puts the character around the
  selection (type it twice for bold or strikethrough), also in table cells and with dead keys.
- Edit mode: a format palette shows above selected text, with buttons to toggle bold, italic,
  strikethrough and inline code, to make a link, to set the header level and to toggle bullet,
  numbered and task lists, and to color the text (with HTML on: pick or type a color, then OK).
  With double-click edit on, a palette button starts the edit, also for text selected in a table
  cell. In a table cell, the palette has the bold, italic, strikethrough, code, link and color
  buttons. A setting hides the palette.

## 1.0.4

- Setting to resolve file paths in code relative to the project root.
- Settings: link to the CSS customization guide.
- Better light theme: GitHub colors and a distinct color for each heading level.
- Tokyo themes: level 6 headings now use their own theme color.
- Ctrl/Cmd-click on a commit hash in inline code lets you open it in the Git log or show its diff.
- Edit mode: sort table rows by a column from the table context menu.
- Edit mode: a sort button on each table header cell sorts the rows by that column.
- Edit mode: move a table column by dragging its header cell onto another header cell.
- Edit mode: click a table cell to edit its text in place; the table stays rendered. An "Edit source" button shows the table's Markdown.
- Edit mode: in a table cell, Tab, Shift+Tab, Enter and the arrow keys move to the next, previous, lower or upper cell.
- Edit mode: drag the right border of a table header cell to resize the column; the width is kept until the document is reloaded.
- Table cells are at least 100px wide, so short columns stay readable.
- Wide tables, math blocks and HTML blocks scroll inside their own box instead of scrolling the whole editor.
- Settings: a "CSS variables…" button edits the page colours, fonts and sizes with colour pickers and sliders, for the selected style and colour theme.

## 1.0.3 - 2026-11-22

- Render raw HTML through an allowlist sanitizer; it is never executed.
- "Render HTML" setting (on by default).
- Ctrl/Cmd-click on a `#anchor` link scrolls the page to its target.

## 1.0.2 - 2026-11-20

- Fix table styling.
- Render list items and quote lines that follow a table.

## 1.0.1 - 2026-11-18

- Open project file paths from inline code.
- Render draw.io diagrams.

## 1.0.0 - 2026-11-18

- Initial release.
- Themes.
- Vim mode.

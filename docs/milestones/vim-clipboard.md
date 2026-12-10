# Vim yank to the system clipboard — milestone notes

With Vim on, a yank also goes to the system clipboard, as with IdeaVim's `clipboard=unnamed`.

## Protocol 2.17: new command name

- `command` `copyText` (page → IDE): `text` is the yanked text. The IDE puts it on the system
  clipboard with `CopyPasteManager`. No new bridge function.
- Size: the `command` channel accepts up to 1 MB for `copyText`; the other commands keep 4 KB.
- Approved by the user.

## Why the IDE writes the clipboard

The page cannot do it. `navigator.clipboard.writeText` needs the `clipboard-write` permission,
which JCEF does not grant. `document.execCommand('copy')` works in Chromium, but JCEF runs with
`--ozone-platform=x11`: the text goes to the X11 clipboard (XWayland). When the IDE runs on Wayland
(`-Dawt.toolkit.name=WLToolkit`), the text does not reach the Wayland clipboard that other
programs read.

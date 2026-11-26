# Commit hash as link — milestone notes

Inline code that is a commit hash of the project repository shows as a link. Ctrl/Cmd-click opens a
chooser: "Show in Git Log" or "Show Diff". GitHub issue #1.

## Protocol 2.9: new message names

- `command` `commitsExist` (page → IDE): at most 16 hashes, each 7..40 hex chars, any case. The IDE
  validates each hash again.
- `commits` (IDE → page): the answer, every asked hash in `exist` or `missing`.
- `link` kind `commit` (page → IDE): `href` is the hash. No new bridge function.

See "Commit hashes in code" in `protocol/PROTOCOL.md` and the fixture
`protocol/fixtures/messages/commits.json`.

## New dependency: Git4Idea

Git4Idea (bundled Git plugin) is an optional plugin dependency, with its own config file. Only the
class that resolves commits imports `git4idea`. Without the Git plugin, `commits` answers every hash
`missing`, and the feature shows no link.

A hash exists only when exactly one project repository has exactly one commit for it. A hash that is
ambiguous in one repository, or that matches in more than one repository, is `missing`.

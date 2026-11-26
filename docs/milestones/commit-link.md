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

## Platform APIs (2026.1)

Checked in the 2026.1 IDE jars (`javap`):

- Git command runner: `git4idea.commands.Git.getInstance().runCommand(GitLineHandler)`, with
  `GitLineHandler(Project, VirtualFile, GitCommand.CAT_FILE)` and `GitHandler.setInputProcessor` to
  write the hashes to stdin. One process per repository per batch.
- Repositories: `git4idea.repo.GitRepositoryManager.getInstance(project).repositories`.
- Jump to the commit in the Log: `com.intellij.vcs.log.impl.VcsLogNavigationUtil.jumpToRevisionAsync(project,
  root, HashImpl.build(fullHash), null)` (`com.intellij.vcs.log.impl.HashImpl`). It needs the full hash.
- Whole-commit diff: `git4idea.changes.GitChangeUtils.getRevisionChanges(project, root, fullHash, false,
  false, false).changes` on a pooled thread, then
  `com.intellij.openapi.vcs.changes.actions.diff.ShowDiffAction.showDiffForChange(project, changes)` on
  the EDT.
- Chooser: `JBPopupFactory.createPopupChooserBuilder(...).createPopup().showInCenterOf(editor component)`.
- Git plugin check: `PluginManagerCore.isLoaded(PluginId.getId("Git4Idea"))`. `isPluginInstalled` is
  also true for a disabled plugin, whose classes are then not available.

Results of the assumptions:

- `git cat-file '--batch-check=%(rest) %(objecttype) %(objectname)'` with input lines `<hash> <hash>`
  prints `<hash> commit <full hash>`, `<hash> blob <full hash>`, `<hash> missing` or `<hash> ambiguous`
  (hints for an ambiguous hash go to stderr, exit code 0). Each line starts with the asked hash, so the
  answer does not depend on line order.
- Upper-case hex is accepted by git; the answer keeps the page case through `%(rest)`.
- In the light test fixture (`BasePlatformTestCase`), the Git plugin services are not available
  (`GitExecutableManager.getInstance()` is null), so a real git lookup is tested only in L5.

## Benchmark: commit lookup

Repository of 5000 generated commits, 16 abbreviated hashes (12 chars), 3 runs, measured from a shell
(process cost; the Git4Idea handler overhead is not included):

| Lookup | Time |
|---|---|
| 16 × `git rev-parse --verify --quiet <hash>^{commit}` | 11.6 – 14.2 ms |
| 1 × `git cat-file --batch-check` with 16 hashes | 1.5 – 2.3 ms |

The batch is about 1/6 of the old way and far under 50 ms. `commitsExistBatchMs` (wall time of
`existing` for 16 hashes in one repository) is in `perf-budget.json` as measure only, to be filled by
the L5 run.

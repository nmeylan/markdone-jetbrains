package ch.nmeylan.markdone.jcef

import com.intellij.ide.plugins.PluginManagerCore
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.extensions.PluginId
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.popup.JBPopupFactory
import com.intellij.openapi.vcs.VcsException
import com.intellij.openapi.vcs.changes.actions.diff.ShowDiffAction
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.vcs.log.impl.HashImpl
import com.intellij.vcs.log.impl.VcsLogNavigationUtil
import git4idea.changes.GitChangeUtils
import git4idea.commands.Git
import git4idea.commands.GitCommand
import git4idea.commands.GitLineHandler
import git4idea.repo.GitRepositoryManager

/**
 * Commit hashes of the project repositories: which hashes are commits, and opening one in the Git log or as a diff.
 * The only class that uses `git4idea`; each entry point checks first that the Git plugin is loaded.
 */
object CommitResolver {
    private val LOG = logger<CommitResolver>()
    private val GIT_PLUGIN = PluginId.getId("Git4Idea")
    private val HASH = Regex("[0-9a-fA-F]{7,40}")
    private const val SHOW_IN_LOG = "Show in Git Log"
    private const val SHOW_DIFF = "Show Diff"

    /**
     * One repository's answer to `git cat-file --batch-check`: [commits] maps each asked hash that names exactly one
     * commit to its full hash; [ambiguous] holds the asked hashes that name more than one object.
     */
    class BatchCheck(val commits: Map<String, String>, val ambiguous: Set<String>)

    private class Commit(val root: VirtualFile, val fullHash: String)

    fun isValidHash(text: String): Boolean = HASH.matches(text)

    /**
     * The hashes of [hashes] that are commits of exactly one repository of [project] and ambiguous in none.
     * Runs git: call it on a pooled thread.
     */
    fun existing(project: Project, hashes: Collection<String>): Set<String> {
        val valid = ArrayList<String>(hashes.size)
        for (hash in hashes) {
            if (isValidHash(hash)) valid.add(hash)
        }
        if (valid.isEmpty() || !isGitLoaded()) return emptySet()
        return uniqueCommits(repositoryChecks(project, valid))
    }

    /**
     * Finds the repository that has [hash] on a pooled thread, then shows at the center of the editor of
     * [markdownFile] a chooser: open the commit in the Git log, or show its diff.
     */
    fun show(project: Project, markdownFile: VirtualFile, hash: String) {
        if (!isValidHash(hash) || !isGitLoaded()) return
        ApplicationManager.getApplication().executeOnPooledThread {
            val commit = locate(project, hash)
            if (commit == null) {
                LOG.info("Refused commit link: not a commit of exactly one repository")
            } else {
                ApplicationManager.getApplication().invokeLater({ showChooser(project, markdownFile, commit) }, project.disposed)
            }
        }
    }

    /** Lines of `--batch-check=%(rest) %(objecttype) %(objectname)`, each input line being `<hash> <hash>`. */
    fun parseBatchCheck(output: List<String>): BatchCheck {
        val commits = HashMap<String, String>()
        val ambiguous = HashSet<String>()
        for (line in output) {
            val parts = line.split(' ')
            when {
                parts.size == 3 && parts[1] == "commit" -> commits[parts[0]] = parts[2]
                parts.size == 2 && parts[1] == "ambiguous" -> ambiguous.add(parts[0])
            }
        }
        return BatchCheck(commits, ambiguous)
    }

    /** The asked hashes that exactly one of [checks] reports as a commit and none reports as ambiguous. */
    fun uniqueCommits(checks: List<BatchCheck>): Set<String> {
        val repositoryCounts = HashMap<String, Int>()
        val ambiguous = HashSet<String>()
        for (check in checks) {
            for (hash in check.commits.keys) repositoryCounts.merge(hash, 1, Int::plus)
            ambiguous.addAll(check.ambiguous)
        }
        val unique = HashSet<String>()
        for ((hash, count) in repositoryCounts) {
            if (count == 1 && hash !in ambiguous) unique.add(hash)
        }
        return unique
    }

    private fun isGitLoaded(): Boolean = PluginManagerCore.isLoaded(GIT_PLUGIN)

    private fun repositoryChecks(project: Project, hashes: List<String>): List<BatchCheck> {
        val checks = ArrayList<BatchCheck>()
        for (repository in GitRepositoryManager.getInstance(project).repositories) {
            checks.add(batchCheck(project, repository.root, hashes))
        }
        return checks
    }

    private fun locate(project: Project, hash: String): Commit? {
        val hashes = listOf(hash)
        val checks = ArrayList<BatchCheck>()
        var found: Commit? = null
        for (repository in GitRepositoryManager.getInstance(project).repositories) {
            val check = batchCheck(project, repository.root, hashes)
            checks.add(check)
            val fullHash = check.commits[hash]
            if (fullHash != null) found = Commit(repository.root, fullHash)
        }
        return if (hash in uniqueCommits(checks)) found else null
    }

    /** One `git cat-file` process for all [hashes]; `%(rest)` echoes the asked hash, so lines need no matching by position. */
    private fun batchCheck(project: Project, root: VirtualFile, hashes: List<String>): BatchCheck {
        val input = StringBuilder(hashes.size * 82)
        for (hash in hashes) input.append(hash).append(' ').append(hash).append('\n')
        val bytes = input.toString().toByteArray(Charsets.US_ASCII)
        val handler = GitLineHandler(project, root, GitCommand.CAT_FILE)
        handler.addParameters("--batch-check=%(rest) %(objecttype) %(objectname)")
        handler.setSilent(true)
        handler.setInputProcessor { stream -> stream.use { it.write(bytes) } }
        val result = Git.getInstance().runCommand(handler)
        if (!result.success()) {
            LOG.info("git cat-file failed in ${root.path}: ${result.errorOutputAsJoinedString}")
            return BatchCheck(emptyMap(), emptySet())
        }
        return parseBatchCheck(result.output)
    }

    private fun showChooser(project: Project, markdownFile: VirtualFile, commit: Commit) {
        val component = FileEditorManager.getInstance(project).getSelectedEditor(markdownFile)?.component ?: return
        JBPopupFactory.getInstance().createPopupChooserBuilder(listOf(SHOW_IN_LOG, SHOW_DIFF))
            .setItemChosenCallback { choice -> open(project, commit, choice) }
            .createPopup()
            .showInCenterOf(component)
    }

    private fun open(project: Project, commit: Commit, choice: String) {
        if (choice == SHOW_IN_LOG) {
            VcsLogNavigationUtil.jumpToRevisionAsync(project, commit.root, HashImpl.build(commit.fullHash), null)
        } else {
            showDiff(project, commit)
        }
    }

    /** Loads the changes of the whole commit from git on a pooled thread, then shows them on the EDT. */
    private fun showDiff(project: Project, commit: Commit) {
        ApplicationManager.getApplication().executeOnPooledThread {
            try {
                val changes = GitChangeUtils.getRevisionChanges(project, commit.root, commit.fullHash, false, false, false).changes
                ApplicationManager.getApplication().invokeLater({ ShowDiffAction.showDiffForChange(project, changes) }, project.disposed)
            } catch (exception: VcsException) {
                LOG.info("Could not load the changes of commit ${commit.fullHash}", exception)
            }
        }
    }
}

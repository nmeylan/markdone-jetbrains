package ch.nmeylan.markdone.actions

import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.ActionPromoter
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.DataContext
import com.intellij.openapi.project.DumbAware
import ch.nmeylan.markdone.editor.WebEditor
import ch.nmeylan.markdone.settings.MdSettings

/**
 * An IntelliJ editor action run by the Edit-mode page; its IntelliJ ID is the part of its action ID after [ID_PREFIX].
 * Disabled (the key goes to the page as before) when the setting is off, with Vim, or when the editor of the page has no focus.
 */
class PageEditorAction : AnAction(), DumbAware {
    override fun getActionUpdateThread() = ActionUpdateThread.EDT

    override fun update(e: AnActionEvent) {
        e.presentation.isEnabledAndVisible = enabledTarget(e.dataContext) != null
    }

    override fun actionPerformed(e: AnActionEvent) {
        val target = enabledTarget(e.dataContext) ?: return
        val id = ActionManager.getInstance().getId(this) ?: return
        target.editorAction(id.removePrefix(ID_PREFIX))
    }

    private fun enabledTarget(context: DataContext): WebEditor? {
        val target = PageUndoRedoAction.target(context) ?: return null
        val settings = MdSettings.getInstance()
        if (!settings.intellijKeymap || settings.vim || !target.isPageEditorFocused) return null
        return target
    }

    companion object {
        const val ID_PREFIX = "ch.nmeylan.markdone.Page."
    }
}

/** Puts [PageEditorAction]s before the other actions of the same shortcut while the page has the focus. */
class PageEditorActionPromoter : ActionPromoter {
    override fun promote(actions: List<AnAction>, context: DataContext): List<AnAction> {
        if (PageUndoRedoAction.target(context) == null) return emptyList()
        return actions.filterIsInstance<PageEditorAction>()
    }
}

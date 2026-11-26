package ch.nmeylan.markdone.settings

import ch.nmeylan.markdone.editor.MdEditor
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.TextEditorWithPreview
import com.intellij.openapi.project.Project
import com.intellij.testFramework.LightVirtualFile

/** The CSS customization guide (`docs/css.md`, bundled in the jar), opened read-only in Edit mode. */
object CssGuide {
    private const val RESOURCE = "/docs/css.md"

    /** The last opened guide: a second open selects its tab instead of opening another one. */
    private var file: LightVirtualFile? = null

    /** Opens the guide in an editor tab of [project] in Edit mode, or selects its tab when it is open. */
    fun open(project: Project) {
        val manager = FileEditorManager.getInstance(project)
        val opened = file
        if (opened != null && manager.isFileOpen(opened)) {
            manager.openFile(opened, true)
            return
        }
        val guide = LightVirtualFile("css.md", readGuide())
        guide.isWritable = false
        file = guide
        for (editor in manager.openFile(guide, true)) {
            if (editor is MdEditor) editor.setLayout(TextEditorWithPreview.Layout.SHOW_PREVIEW)
        }
    }

    private fun readGuide(): String {
        val stream = CssGuide::class.java.getResourceAsStream(RESOURCE) ?: error("$RESOURCE is not in the plugin")
        return stream.use { String(it.readAllBytes(), Charsets.UTF_8) }
    }
}

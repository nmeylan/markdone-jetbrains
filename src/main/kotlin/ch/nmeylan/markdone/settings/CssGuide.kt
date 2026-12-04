package ch.nmeylan.markdone.settings

import ch.nmeylan.markdone.editor.MdEditor
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.OpenFileDescriptor
import com.intellij.openapi.fileEditor.TextEditorWithPreview
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.Key
import com.intellij.testFramework.LightVirtualFile

/** The CSS customization guide (`docs/css.md`, bundled in the jar), opened read-only in Edit mode. */
object CssGuide {
    private const val RESOURCE = "/docs/css.md"

    /** Marks the guide file, so that a second open in the same project selects its tab instead of opening another one. */
    private val GUIDE = Key.create<Boolean>("markdone.cssGuide")

    /** Opens the guide in an editor tab of [project] in Edit mode, or selects its tab when it is open. */
    fun open(project: Project) {
        val manager = FileEditorManager.getInstance(project)
        val opened = findOpenGuide(manager)
        if (opened != null) {
            manager.openEditor(OpenFileDescriptor(project, opened), true)
            return
        }
        val guide = LightVirtualFile("css.md", readGuide())
        guide.isWritable = false
        guide.putUserData(GUIDE, true)
        for (editor in manager.openEditor(OpenFileDescriptor(project, guide), true)) {
            if (editor is MdEditor) editor.setLayout(TextEditorWithPreview.Layout.SHOW_PREVIEW)
        }
    }

    private fun findOpenGuide(manager: FileEditorManager): LightVirtualFile? {
        for (file in manager.openFiles) {
            if (file is LightVirtualFile && file.getUserData(GUIDE) == true) return file
        }
        return null
    }

    private fun readGuide(): String {
        val stream = CssGuide::class.java.getResourceAsStream(RESOURCE) ?: error("$RESOURCE is not in the plugin")
        return stream.use { String(it.readAllBytes(), Charsets.UTF_8) }
    }
}

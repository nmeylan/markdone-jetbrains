package ch.nmeylan.markdone.actions

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.DataContext
import com.intellij.openapi.actionSystem.PlatformCoreDataKeys
import com.intellij.openapi.actionSystem.impl.SimpleDataContext
import com.intellij.openapi.editor.actions.CaretStop
import com.intellij.openapi.editor.ex.EditorSettingsExternalizable
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.keymap.KeymapManager
import com.intellij.openapi.util.Disposer
import com.intellij.testFramework.TestActionEvent
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import ch.nmeylan.markdone.editor.WebEditor
import ch.nmeylan.markdone.jcef.FakePage
import ch.nmeylan.markdone.jcef.FakePageFactory
import ch.nmeylan.markdone.jcef.NO_CSS
import ch.nmeylan.markdone.jcef.SharedBrowserService
import ch.nmeylan.markdone.settings.MdSettings
import ch.nmeylan.markdone.sync.FakeScheduler
import ch.nmeylan.markdone.sync.PageMessage
import java.awt.Component
import java.nio.file.Files
import java.nio.file.Path
import javax.swing.JPanel

/** IntelliJ editor shortcuts with the focus in the page editor run the action in the page. */
class PageEditorActionsTest : BasePlatformTestCase() {
    private val factory = FakePageFactory()
    private lateinit var page: FakePage
    private lateinit var docId: String

    override fun setUp() {
        super.setUp()
        val service = SharedBrowserService().apply {
            factory = this@PageEditorActionsTest.factory
            runOnEdt = { it() }
            loadCss = NO_CSS
            remoteImagesSetting = { false }
            syncScheduler = FakeScheduler()
        }
        Disposer.register(testRootDisposable, service)
        val file = myFixture.addFileToProject("k.md", "abc").virtualFile
        val web = WebEditor(project, file, FileDocumentManager.getInstance().getDocument(file)!!) { service }
        Disposer.register(testRootDisposable, web)
        web.onShown()
        page = factory.pages.single()
        page.deliver(PageMessage.Ready(2))
        docId = page.lastDocId()
        page.deliver(PageMessage.Opened(docId, 0))
        page.deliver(PageMessage.EditorFocus(docId, true))
        page.sent.clear()
    }

    override fun tearDown() {
        try {
            MdSettings.getInstance().loadState(MdSettings.SettingsState())
        } finally {
            super.tearDown()
        }
    }

    private fun context(component: Component): DataContext =
        SimpleDataContext.getSimpleContext(PlatformCoreDataKeys.CONTEXT_COMPONENT, component)

    private fun pageAction(id: String): AnAction = ActionManager.getInstance().getAction(PageEditorAction.ID_PREFIX + id)

    /** Runs `update`, then `actionPerformed` when enabled; returns whether the action was enabled. */
    private fun press(action: AnAction, component: Component): Boolean {
        val e = TestActionEvent.createTestEvent(action, context(component))
        action.update(e)
        if (e.presentation.isEnabled) action.actionPerformed(e)
        return e.presentation.isEnabled
    }

    private fun stopName(stop: CaretStop): String =
        if (stop.isAtStart && stop.isAtEnd) "both" else if (stop.isAtStart) "start" else if (stop.isAtEnd) "end" else "none"

    private fun expectedCaretStops(): JsonObject {
        val options = EditorSettingsExternalizable.getInstance().caretStopOptions
        return JsonParser.parseString(
            """{"backward": {"word": "${stopName(options.backwardPolicy.wordStop)}", "line": "${stopName(options.backwardPolicy.lineStop)}"},
               "forward": {"word": "${stopName(options.forwardPolicy.wordStop)}", "line": "${stopName(options.forwardPolicy.lineStop)}"}}"""
        ).asJsonObject
    }

    fun testEveryEditorActionUsesItsShortcutAndRunsInThePage() {
        val fixture = JsonParser.parseString(Files.readString(Path.of("protocol/fixtures/messages/editor-action.json"))).asJsonObject
        val ids = fixture["ids"].asJsonArray
        assertEquals(24, ids.size())
        val keymap = KeymapManager.getInstance().activeKeymap
        for (element in ids) {
            val id = element.asString
            assertTrue(id, pageAction(id) is PageEditorAction)
            assertEquals(id, keymap.getShortcuts(id).toList(), keymap.getShortcuts(PageEditorAction.ID_PREFIX + id).toList())
        }

        val ours = pageAction("EditorLineEnd")
        val platform = ActionManager.getInstance().getAction("EditorLineEnd")
        assertEquals(listOf(ours), PageEditorActionPromoter().promote(listOf(platform, ours), context(page.component)))

        for (id in listOf("EditorLineEndWithSelection", "\$SelectAll")) {
            assertTrue(id, press(pageAction(id), page.component))
            val message = page.sent.single()
            assertEquals("editorAction", message["type"].asString)
            assertEquals(docId, message["docId"].asString)
            assertEquals(id, message["action"].asString)
            assertEquals(expectedCaretStops(), message["caretStops"])
            page.sent.clear()
        }
    }

    fun testActionIsDisabledAndSendsNothingWithoutFocusSettingOrPage() {
        val action = pageAction("EditorLineEndWithSelection")
        val settings = MdSettings.getInstance()

        page.deliver(PageMessage.EditorFocus(docId, false))
        assertFalse("Focus outside the editor content", press(action, page.component))
        page.deliver(PageMessage.EditorFocus(docId, true))

        settings.intellijKeymap = false
        assertFalse("Setting off", press(action, page.component))
        settings.intellijKeymap = true

        val other = JPanel()
        assertFalse("Focus outside the page", press(action, other))

        settings.vim = true
        assertFalse("Vim", press(action, page.component))
        assertEquals(emptyList<AnAction>(), PageEditorActionPromoter().promote(listOf(action), context(other)))
        assertEquals(emptyList<JsonObject>(), page.sent.filter { it["type"].asString == "editorAction" })
    }
}

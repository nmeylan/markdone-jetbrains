package ch.nmeylan.markdone.settings

import ch.nmeylan.markdone.editor.MdEditor
import ch.nmeylan.markdone.editor.WebEditor
import ch.nmeylan.markdone.jcef.AssetRequestHandler
import ch.nmeylan.markdone.jcef.FakePageFactory
import ch.nmeylan.markdone.jcef.NO_CSS
import ch.nmeylan.markdone.jcef.SharedBrowserService
import ch.nmeylan.markdone.sync.FakeScheduler
import ch.nmeylan.markdone.sync.PageMessage
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.TextEditorWithPreview.Layout
import com.intellij.testFramework.FileEditorManagerTestCase
import com.intellij.testFramework.replaceService
import com.intellij.ui.components.ActionLink
import com.intellij.util.xmlb.XmlSerializer

/** Settings: persistence, ranges, change events, settings page. */
class MdSettingsTest : FileEditorManagerTestCase() {
    private val settings get() = MdSettings.getInstance()

    override fun tearDown() {
        try {
            settings.loadState(MdSettings.SettingsState())
            MdProjectSettings.getInstance(project).loadState(MdProjectSettings.ProjectState())
        } finally {
            super.tearDown()
        }
    }

    private fun countChanges(): () -> Int {
        var n = 0
        ApplicationManager.getApplication().messageBus.connect(testRootDisposable).subscribe(MdSettings.TOPIC, MdSettings.Listener { n++ })
        return { n }
    }

    fun testDefaults() {
        assertEquals("", settings.globalCss)
        assertFalse(settings.remoteImages)
        assertEquals(20, settings.largeFileLimitMb)
        val mib = 1024L * 1024
        assertFalse("20 MiB + some bytes: still 20 MB", settings.isAboveLargeFileLimit(20 * mib + 113))
        assertFalse(settings.isAboveLargeFileLimit(21 * mib - 1))
        assertTrue(settings.isAboveLargeFileLimit(21 * mib))
        assertEquals(MdStyle.DEFAULT, settings.style)
        assertEquals(MdColorTheme.IDE, settings.colorTheme)
        assertEquals(MdLineNumbers.OFF, settings.lineNumbers)
        assertTrue(settings.math && settings.mermaid && settings.highlight && settings.softBreaks && settings.intellijKeymap && settings.formatPalette && settings.tableCellPopup && settings.notesList && settings.noteRanges)
        assertFalse(settings.doubleClickEdit || settings.vim || settings.openInEditMode || settings.pathsFromProjectRoot)
        assertEquals(1.0, settings.zoom)
        assertEquals(".markdone/style.css", MdProjectSettings.getInstance(project).projectCssPath)
    }

    fun testStateSurvivesSerialization() {
        settings.globalCss = "p { color: red }"
        settings.remoteImages = true
        settings.largeFileLimitMb = 3
        settings.style = MdStyle.SERIF
        settings.colorTheme = MdColorTheme.TOKYO_MOON
        settings.lineNumbers = MdLineNumbers.RELATIVE
        settings.math = false
        settings.mermaid = false
        settings.highlight = false
        settings.softBreaks = false
        settings.doubleClickEdit = true
        settings.formatPalette = false
        settings.tableCellPopup = false
        settings.notesList = false
        settings.noteRanges = false
        settings.vim = true
        settings.openInEditMode = true
        settings.pathsFromProjectRoot = true
        settings.intellijKeymap = false
        settings.zoomIn()
        val xml = XmlSerializer.serialize(settings.state)
        val copy = MdSettings()
        copy.loadState(XmlSerializer.deserialize(xml, MdSettings.SettingsState::class.java))
        assertEquals("p { color: red }", copy.globalCss)
        assertTrue(copy.remoteImages)
        assertEquals(3, copy.largeFileLimitMb)
        assertEquals(MdStyle.SERIF, copy.style)
        assertEquals(MdColorTheme.TOKYO_MOON, copy.colorTheme)
        assertEquals(MdLineNumbers.RELATIVE, copy.lineNumbers)
        assertFalse(copy.math || copy.mermaid || copy.highlight || copy.softBreaks || copy.intellijKeymap || copy.formatPalette || copy.tableCellPopup || copy.notesList || copy.noteRanges)
        assertTrue(copy.doubleClickEdit && copy.vim && copy.openInEditMode && copy.pathsFromProjectRoot)
        assertEquals(1.1, copy.zoom)
    }

    fun testZoomStepsAndClamps() {
        val changes = countChanges()
        settings.zoomIn()
        assertEquals(1.1, settings.zoom)
        settings.zoomOut()
        settings.zoomOut()
        assertEquals(0.9, settings.zoom)
        repeat(30) { settings.zoomIn() }
        assertEquals(3.0, settings.zoom)
        val atMax = changes()
        settings.zoomIn()
        assertEquals("No event at the limit", atMax, changes())
        repeat(30) { settings.zoomOut() }
        assertEquals(0.5, settings.zoom)
        settings.zoomReset()
        assertEquals(1.0, settings.zoom)
        settings.zoomPercent = 130
        assertEquals(1.3, settings.zoom)
        settings.zoomPercent = 900
        assertEquals(3.0, settings.zoom)
        settings.zoomPercent = 0
        assertEquals(0.5, settings.zoom)
    }

    fun testLargeFileLimitRangeAndEvents() {
        val changes = countChanges()
        settings.largeFileLimitMb = 0
        assertEquals(1, settings.largeFileLimitMb)
        settings.largeFileLimitMb = 50
        assertEquals(20, settings.largeFileLimitMb)
        assertEquals(2, changes())
        settings.largeFileLimitMb = 20
        settings.style = MdStyle.DEFAULT
        settings.math = true
        assertEquals("Same values: no event", 2, changes())
        settings.style = MdStyle.COMPACT
        settings.mermaid = false
        settings.highlight = false
        assertEquals(5, changes())
    }

    fun testSettingsPageAppliesWithoutRestart() {
        val changes = countChanges()
        val ep = com.intellij.openapi.options.Configurable.PROJECT_CONFIGURABLE.getExtensions(project).single { it.id == "ch.nmeylan.markdone.settings" }
        assertEquals("tools", ep.parentId)
        assertEquals("Markdone", ep.displayName)
        val page = MdConfigurable(project)
        try {
            assertNotNull(page.createComponent())
            page.reset()
            assertFalse("A new page has no changes", page.isModified)
            page.apply()
            assertEquals("Apply without a change publishes nothing", 0, changes())
            settings.zoomIn()
            settings.style = MdStyle.SERIF
            assertTrue("The page shows other values than the settings", page.isModified)
            page.reset()
            assertFalse(page.isModified)
        } finally {
            page.disposeUIResources()
        }
    }

    fun testZoomAndStyleActionsOfTheContextMenu() {
        val event = { com.intellij.testFramework.TestActionEvent.createTestEvent() }
        ch.nmeylan.markdone.actions.ZoomInAction().actionPerformed(event())
        ch.nmeylan.markdone.actions.ZoomInAction().actionPerformed(event())
        assertEquals(1.2, settings.zoom)
        ch.nmeylan.markdone.actions.ZoomOutAction().actionPerformed(event())
        assertEquals(1.1, settings.zoom)
        ch.nmeylan.markdone.actions.ZoomResetAction().actionPerformed(event())
        assertEquals(1.0, settings.zoom)
        val serif = ch.nmeylan.markdone.actions.StyleSerifAction()
        val default = ch.nmeylan.markdone.actions.StyleDefaultAction()
        assertTrue(default.isSelected(event()))
        assertFalse(serif.isSelected(event()))
        serif.setSelected(event(), true)
        assertEquals(MdStyle.SERIF, settings.style)
        assertTrue(serif.isSelected(event()))
        assertFalse(default.isSelected(event()))
        // Clicking the selected item again keeps it (radio-like).
        serif.setSelected(event(), false)
        assertEquals(MdStyle.SERIF, settings.style)
    }

    private fun <T : javax.swing.JComponent> find(root: javax.swing.JComponent, type: Class<T>): T =
        com.intellij.util.ui.UIUtil.findComponentOfType(root, type) ?: error("no ${type.simpleName}")

    /** An integer percent spinner; after a step and apply the page is not modified. */
    fun testZoomSpinnerStepThenApplyIsNotModified() {
        val page = MdConfigurable(project)
        try {
            val root = page.createComponent()!!
            page.reset()
            val spinner = find(root, com.intellij.ui.JBIntSpinner::class.java)
            spinner.value = spinner.nextValue
            assertTrue(page.isModified)
            page.apply()
            assertEquals(1.1, settings.zoom)
            assertFalse(page.isModified)
        } finally {
            page.disposeUIResources()
        }
    }

    fun testSettingsPageRefusesTooLargeCssAndPathsOutsideTheProject() {
        val page = MdConfigurable(project)
        try {
            val root = page.createComponent()!!
            page.reset()
            val css = find(root, com.intellij.ui.components.JBTextArea::class.java)
            css.text = "a".repeat(ch.nmeylan.markdone.css.UserCssService.MAX_BYTES + 1)
            assertThrows(com.intellij.openapi.options.ConfigurationException::class.java) { page.apply() }
            assertEquals("", settings.globalCss)
            css.text = "p {}"
            val path = find(root, com.intellij.ui.components.JBTextField::class.java)
            for (bad in listOf("../x.css", "/etc/x.css", "")) {
                path.text = bad
                assertThrows(com.intellij.openapi.options.ConfigurationException::class.java) { page.apply() }
            }
            assertEquals(".markdone/style.css", MdProjectSettings.getInstance(project).projectCssPath)
            path.text = "docs/style.css"
            page.apply()
            assertEquals("p {}", settings.globalCss)
            assertEquals("docs/style.css", MdProjectSettings.getInstance(project).projectCssPath)
        } finally {
            page.disposeUIResources()
        }
    }

    /** A state loaded from outside (Settings Sync, import) publishes the change. */
    fun testLoadStatePublishesTheChange() {
        val changes = countChanges()
        settings.loadState(MdSettings.SettingsState().apply { zoomPercent = 120 })
        com.intellij.testFramework.PlatformTestUtil.dispatchAllInvocationEventsInIdeEventQueue()
        assertEquals(1.2, settings.zoom)
        assertEquals(1, changes())
        MdProjectSettings.getInstance(project).loadState(MdProjectSettings.ProjectState().apply { projectCssPath = "a.css" })
        com.intellij.testFramework.PlatformTestUtil.dispatchAllInvocationEventsInIdeEventQueue()
        assertEquals(2, changes())
    }

    fun testDrawioSettings() {
        assertTrue(settings.drawio)
        assertEquals("drawio:{path}#{page}", settings.drawioPattern)
        val changes = countChanges()
        settings.drawio = false
        settings.drawioPattern = "[[{path}@@{page}]]"
        assertEquals(2, changes())
        val copy = MdSettings()
        copy.loadState(XmlSerializer.deserialize(XmlSerializer.serialize(settings.state), MdSettings.SettingsState::class.java))
        assertFalse(copy.drawio)
        assertEquals("[[{path}@@{page}]]", copy.drawioPattern)
        settings.drawioPattern = "x".repeat(101)
        assertEquals("Above 100 characters: the default goes to the page", "drawio:{path}#{page}", settings.drawioPattern)
    }

    fun testHtmlSetting() {
        assertTrue("On by default", settings.html)
        val changes = countChanges()
        settings.html = false
        settings.html = false
        assertEquals("Same value: no event", 1, changes())
        val copy = MdSettings()
        copy.loadState(XmlSerializer.deserialize(XmlSerializer.serialize(settings.state), MdSettings.SettingsState::class.java))
        assertFalse(copy.html)
    }

    fun testDrawioPatternValidation() {
        for (ok in listOf("drawio:{path}#{page}", "dio:{path}@@{page}", "[[{path}|{page}]]", "{path}", "x:{path}!", "{path}#{page}", "a{path}b{page}c")) {
            assertNull(ok, MdSettings.drawioPatternError(ok))
        }
        for (bad in listOf(
            "", "drawio:", "{path}{path}", "{page}", "{page}#{path}", "{path}#{page}#{page}", "{path}{page}", "{path} {page}",
            "{path}){page}", "{path}]{page}", "{path}\t{page}", "{path}\n{page}", "{path}#{page}" + "x".repeat(100),
        )) {
            assertNotNull(bad, MdSettings.drawioPatternError(bad))
        }
        assertEquals(100, MdSettings.MAX_DRAWIO_PATTERN)
        assertNull(MdSettings.drawioPatternError("{path}#{page}" + "x".repeat(100 - "{path}#{page}".length)))
    }

    /** Clicks the guide link of a new settings page. */
    private fun clickGuideLink() {
        val page = MdConfigurable(project)
        try {
            find(page.createComponent()!!, ActionLink::class.java).doClick()
        } finally {
            page.disposeUIResources()
        }
    }

    private fun guideEditors(): List<MdEditor> {
        val editors = mutableListOf<MdEditor>()
        for (editor in FileEditorManager.getInstance(project).allEditors) {
            if (editor is MdEditor && editor.file?.name == "css.md") editors += editor
        }
        return editors
    }

    fun testGuideLinkOpensTheBundledGuideReadOnlyInEditMode() {
        val factory = FakePageFactory()
        val browsers = SharedBrowserService().apply {
            this.factory = factory
            runOnEdt = { it() }
            loadCss = NO_CSS
            remoteImagesSetting = { false }
            syncScheduler = FakeScheduler()
        }
        ApplicationManager.getApplication().replaceService(SharedBrowserService::class.java, browsers, testRootDisposable)
        clickGuideLink()
        val editor = guideEditors().single()
        assertEquals(Layout.SHOW_PREVIEW, editor.getLayout())
        val file = editor.file!!
        assertNull(file.parent)
        assertFalse(file.isWritable)
        val document = FileDocumentManager.getInstance().getDocument(file)!!
        assertFalse(document.isWritable)
        assertTrue(document.text.startsWith("# Custom CSS for Edit mode"))
        (editor.previewEditor as WebEditor).onShown()
        val page = factory.pages.single()
        page.deliver(PageMessage.Ready(2))
        val docId = page.lastDocId()
        assertEquals(200, page.assets.respond("${AssetRequestHandler.ORIGIN}/doc/$docId").status)
        assertEquals("No directory: no local file", 404, page.assets.respond("${AssetRequestHandler.ORIGIN}/file/$docId/a.png").status)
    }

    fun testGuideLinkSelectsTheOpenGuide() {
        clickGuideLink()
        myFixture.configureByText("other.md", "# Other\n")
        clickGuideLink()
        val guide = guideEditors().single()
        assertEquals(guide.file, FileEditorManager.getInstance(project).selectedFiles.single())
    }
}

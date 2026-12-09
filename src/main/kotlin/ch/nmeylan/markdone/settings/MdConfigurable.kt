package ch.nmeylan.markdone.settings

import com.intellij.openapi.options.BoundConfigurable
import com.intellij.openapi.options.ConfigurationException
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.ComboBox
import com.intellij.openapi.ui.DialogPanel
import com.intellij.openapi.ui.Messages
import com.intellij.ui.JBColor
import com.intellij.ui.components.JBTextArea
import com.intellij.ui.dsl.listCellRenderer.textListCellRenderer
import com.intellij.ui.dsl.builder.Align
import com.intellij.ui.dsl.builder.AlignX
import com.intellij.ui.dsl.builder.Cell
import com.intellij.ui.dsl.builder.bindIntValue
import com.intellij.ui.dsl.builder.bindItem
import com.intellij.ui.dsl.builder.bindSelected
import com.intellij.ui.dsl.builder.bindText
import com.intellij.ui.dsl.builder.panel
import com.intellij.ui.dsl.builder.rows
import ch.nmeylan.markdone.css.CssSelection
import ch.nmeylan.markdone.css.UserCssService
import ch.nmeylan.markdone.css.UserCssVariables

/**
 * Settings → Tools → Markdone. Application settings ([MdSettings]) and the
 * project CSS path of [project] ([MdProjectSettings]). Apply publishes [MdSettings.TOPIC]: no restart.
 */
class MdConfigurable(private val project: Project) : BoundConfigurable(DISPLAY_NAME) {

    private var dialogPanel: DialogPanel? = null

    /** BoundConfigurable does not run the `validationOnApply` checks itself: an error keeps the old settings. */
    override fun apply() {
        dialogPanel?.validateAll()?.firstOrNull()?.let { throw ConfigurationException(it.message) }
        super.apply()
    }

    override fun createPanel(): DialogPanel {
        val settings = MdSettings.getInstance()
        val projectSettings = MdProjectSettings.getInstance(project)
        lateinit var styleComboBox: Cell<ComboBox<MdStyle>>
        lateinit var colorThemeComboBox: Cell<ComboBox<MdColorTheme>>
        return panel {
            group("Custom CSS") {
                row {
                    label("Global CSS:")
                }
                row {
                    val css = textArea().rows(12).align(Align.FILL)
                        .bindText(settings::globalCss)
                        .validationOnApply {
                            if (it.text.toByteArray().size > UserCssService.MAX_BYTES) error("Larger than ${UserCssService.MAX_BYTES / 1024} KB") else null
                        }
                    button("Reset") { css.component.text = "" }
                    button("CSS variables…") {
                        editCssVariables(css.component, styleComboBox.component.item, colorThemeComboBox.component.item)
                    }
                }.resizableRow()
                row("Project CSS file:") {
                    val path = textField().align(AlignX.FILL)
                        .bindText(projectSettings::projectCssPath)
                        .comment("Relative to the project directory. Used only in trusted projects.")
                        .validationOnApply {
                            if (UserCssService.insideRelativePath(it.text) == null) error("Must be a relative path inside the project directory") else null
                        }
                    button("Reset") { path.component.text = MdProjectSettings.DEFAULT_CSS_PATH }
                }
                row {
                    link("CSS customization guide") { CssGuide.open(project) }
                }
            }
            group("Edit Mode") {
                row("Style:") {
                    styleComboBox = comboBox(MdStyle.entries, textListCellRenderer { it?.label.orEmpty() })
                        .bindItem({ settings.style }, { settings.style = it ?: MdStyle.DEFAULT })
                }
                row("Color theme:") {
                    colorThemeComboBox = comboBox(MdColorTheme.entries, textListCellRenderer { it?.label.orEmpty() })
                        .bindItem({ settings.colorTheme }, { settings.colorTheme = it ?: MdColorTheme.IDE })
                        .comment("Tokyo Night themes: https://github.com/tcmmichaelb139/obsidian-tokyonight")
                }
                row("Line numbers:") {
                    comboBox(MdLineNumbers.entries, textListCellRenderer { it?.label.orEmpty() })
                        .bindItem({ settings.lineNumbers }, { settings.lineNumbers = it ?: MdLineNumbers.OFF })
                }
                row("Zoom (%):") {
                    // Integer percent: a double spinner gives values like 1.1000000000000003 (never equal to the setting).
                    spinner(MdSettings.MIN_ZOOM_PERCENT..MdSettings.MAX_ZOOM_PERCENT, MdSettings.ZOOM_STEP_PERCENT)
                        .bindIntValue(settings::zoomPercent)
                }
                row {
                    checkBox("Math").bindSelected(settings::math)
                }
                row {
                    checkBox("Mermaid diagrams").bindSelected(settings::mermaid)
                }
                row {
                    checkBox("Render draw.io diagrams").bindSelected(settings::drawio)
                        .comment("Shows a .drawio file of the project for a drawio: line, or an image or link alone in its paragraph.")
                }
                row("draw.io reference pattern:") {
                    textField().align(AlignX.FILL).bindText(settings::drawioPattern)
                        .comment("Template of the drawio: line, with one {path} and optionally {page}. The separator between them also splits ![x](a.drawio#Page).")
                        .validationOnApply { MdSettings.drawioPatternError(it.text)?.let { message -> error(message) } }
                }
                row {
                    checkBox("Render HTML").bindSelected(settings::html)
                        .comment("Shows raw HTML through an allowlist sanitizer; it never runs. Off: shows the HTML source.")
                }
                row {
                    checkBox("Paths are relative to the project root").bindSelected(settings::pathsFromProjectRoot)
                        .comment("For file paths in inline code. Off: relative to the Markdown file. Applies to documents opened afterwards.")
                }
                row {
                    checkBox("Code highlighting").bindSelected(settings::highlight)
                }
                row {
                    checkBox("Soft line breaks").bindSelected(settings::softBreaks)
                        .comment("Shows a single line feed in a paragraph as a line break. Off: as a space.")
                }
                row {
                    checkBox("Open files in Edit mode").bindSelected(settings::openInEditMode)
                        .comment("Opens a Markdown file in Edit mode instead of Source. A file above the large-file limit opens in Source.")
                }
                row {
                    checkBox("Edit on double-click").bindSelected(settings::doubleClickEdit)
                        .comment("The page is editable only after a double-click. Escape or leaving the page ends the edit.")
                }
                row {
                    checkBox("Show the format palette on selection").bindSelected(settings::formatPalette)
                        .comment("A toolbar above the selected text formats it (bold, italic, lists, color...).")
                }
                row {
                    checkBox("Edit table cells in a popup").bindSelected(settings::tableCellPopup)
                        .comment("A table cell opens in a larger editor with an OK button. Off: the cell is edited in place.")
                }
                row {
                    checkBox("Show notes list").bindSelected(settings::notesList)
                        .comment("A panel at the top right lists the quotes (lines that start with \">\"). A click goes to the note.")
                }
                row {
                    checkBox("Highlight note ranges").bindSelected(settings::noteRanges)
                        .comment("A note that starts with l12, rl-3 or rl+3 colours the lines it refers to.")
                }
                row {
                    checkBox("Use the IntelliJ keymap").bindSelected(settings::intellijKeymap)
                        .comment("Caret moves, selection, duplicate, delete, join and move line use your IDE shortcuts. Not with Vim key bindings.")
                }
                row {
                    checkBox("Vim key bindings").bindSelected(settings::vim)
                        .comment("CodeMirror's Vim emulation, not IdeaVim. It takes the key mappings of your .ideavimrc.")
                }
                val vimrc = VimRc.load()
                row {
                    label(
                        if (vimrc.source == null) "No .ideavimrc found."
                        else "${vimrc.source}: ${vimrc.mappings.size} mappings used, ${vimrc.skipped.size} lines skipped."
                    )
                }
                if (vimrc.skipped.isNotEmpty()) {
                    row {
                        textArea().rows(4).align(Align.FILL).applyToComponent {
                            isEditable = false
                            text = vimrc.skipped.joinToString("\n")
                        }
                    }
                }
                row {
                    checkBox("Remote images").bindSelected(settings::remoteImages)
                        .comment("Loads http(s) images from the network.")
                }
                row("Large-file limit (MB):") {
                    spinner(1..MdSettings.MAX_LARGE_FILE_MB).bindIntValue(settings::largeFileLimitMb)
                        .comment("Larger files open in Source mode only.")
                }
            }
        }.also { dialogPanel = it }
    }

    /** Opens the CSS variables dialog for the selected (maybe not applied) style and colour theme. */
    private fun editCssVariables(textArea: JBTextArea, style: MdStyle?, colorTheme: MdColorTheme?) {
        val selection = CssSelection(
            (colorTheme ?: MdColorTheme.IDE).id,
            !JBColor.isBright(),
            (style ?: MdStyle.DEFAULT).id,
        )
        val variables = UserCssVariables.read(textArea.text, selection)
        if (variables == null) {
            Messages.showErrorDialog(
                textArea,
                "The global CSS has a syntax error: unbalanced braces, an unclosed comment or an unclosed string.",
                "CSS Variables",
            )
            return
        }
        val dialog = CssVariablesDialog(textArea, variables, selection)
        if (dialog.showAndGet()) textArea.text = dialog.resultCss()
    }

    companion object {
        const val DISPLAY_NAME = "Markdone"
    }
}

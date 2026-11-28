package ch.nmeylan.markdone.settings

import ch.nmeylan.markdone.css.CssSelection
import ch.nmeylan.markdone.css.CssVariable
import ch.nmeylan.markdone.css.CssVariableCatalog
import ch.nmeylan.markdone.css.CssVariableGroup
import ch.nmeylan.markdone.css.CssVariableKind
import ch.nmeylan.markdone.css.SliderRange
import ch.nmeylan.markdone.css.UserCssVariables
import com.intellij.openapi.ui.DialogWrapper
import com.intellij.openapi.ui.ValidationInfo
import com.intellij.ui.ColorPanel
import com.intellij.ui.DocumentAdapter
import com.intellij.ui.components.JBScrollPane
import com.intellij.ui.components.JBTextField
import com.intellij.ui.dsl.builder.AlignX
import com.intellij.ui.dsl.builder.Panel
import com.intellij.ui.dsl.builder.Row
import com.intellij.ui.dsl.builder.panel
import com.intellij.util.ui.JBUI
import java.awt.Component
import javax.swing.JComponent
import javax.swing.JSlider
import javax.swing.event.DocumentEvent
import kotlin.math.roundToInt

/**
 * Edits the page CSS variables of the global CSS for [selection]. The rows show the values read by [variables];
 * after OK, [resultCss] is the global CSS with the changed rows written.
 */
class CssVariablesDialog(
    parent: Component,
    private val variables: UserCssVariables,
    private val selection: CssSelection,
) : DialogWrapper(parent, true) {

    private val rows = ArrayList<CssVariableRow>()

    init {
        title = "CSS Variables"
        init()
        initValidation()
    }

    /** Global CSS with the rows whose text differs from the value shown at open. */
    fun resultCss(): String {
        val changedValues = HashMap<String, String>()
        for (row in rows) {
            if (row.textField.text != row.shownAtOpen) changedValues[row.variable.name] = row.textField.text
        }
        return variables.apply(changedValues)
    }

    override fun createCenterPanel(): JComponent {
        val content = panel {
            for (group in CssVariableGroup.entries) {
                group(group.label) { addRows(this, group) }
            }
        }
        for (row in rows) row.showTextInEditor()
        refreshColorPreviews()
        val scrollPane = JBScrollPane(content)
        scrollPane.preferredSize = JBUI.size(760, 560)
        return scrollPane
    }

    override fun doValidateAll(): List<ValidationInfo> {
        val errors = ArrayList<ValidationInfo>()
        for (row in rows) {
            if (!UserCssVariables.isValidValue(row.textField.text)) {
                errors.add(ValidationInfo("Empty, or has ; { } or an open comment or string", row.textField))
            }
        }
        return errors
    }

    private fun addRows(panel: Panel, group: CssVariableGroup) {
        for (variable in CssVariableCatalog.variables) {
            if (variable.group != group) continue
            panel.row { addRow(this, variable) }
        }
    }

    private fun addRow(row: Row, variable: CssVariable) {
        row.label(variable.label).applyToComponent { toolTipText = variable.name }
        val colorPanel = if (variable.kind == CssVariableKind.COLOR) row.cell(ColorPanel()).component else null
        val slider = variable.slider?.let { row.cell(JSlider(0, tickCount(it))).component }
        if (colorPanel == null && slider == null) row.cell()
        val textField = row.textField().align(AlignX.FILL).resizableColumn().component
        val shownValue = variables.shownValue(variable)
        textField.text = shownValue
        val variableRow = CssVariableRow(variable, shownValue, textField, colorPanel, slider)
        rows.add(variableRow)
        row.button("Reset") { textField.text = variables.baselineValue(variable) }
    }

    private fun tickCount(range: SliderRange): Int = ((range.maximum - range.minimum) / range.step).roundToInt()

    private fun refreshColorPreviews() {
        val shownValues = HashMap<String, String>()
        for (row in rows) shownValues[row.variable.name] = row.textField.text
        for (row in rows) {
            val colorPanel = row.colorPanel ?: continue
            row.updatingEditor = true
            colorPanel.selectedColor = CssVariableCatalog.previewColor(row.textField.text, shownValues, selection)
            row.updatingEditor = false
        }
    }

    /** One variable: the typed editor writes into [textField] only on user input. */
    private inner class CssVariableRow(
        val variable: CssVariable,
        val shownAtOpen: String,
        val textField: JBTextField,
        val colorPanel: ColorPanel?,
        val slider: JSlider?,
    ) {
        var updatingEditor = false

        init {
            textField.document.addDocumentListener(object : DocumentAdapter() {
                override fun textChanged(event: DocumentEvent) {
                    showTextInEditor()
                    refreshColorPreviews()
                }
            })
            colorPanel?.addActionListener { writeColor() }
            slider?.addChangeListener { writeSliderValue() }
        }

        fun showTextInEditor() {
            val range = variable.slider ?: return
            val slider = slider ?: return
            updatingEditor = true
            val number = range.parse(textField.text)
            slider.value = if (number == null) 0 else ((number - range.minimum) / range.step).roundToInt()
            updatingEditor = false
        }

        private fun writeColor() {
            if (updatingEditor) return
            val color = colorPanel?.selectedColor ?: return
            textField.text = String.format("#%02x%02x%02x", color.red, color.green, color.blue)
        }

        private fun writeSliderValue() {
            if (updatingEditor) return
            val range = variable.slider ?: return
            val slider = slider ?: return
            textField.text = range.format(range.minimum + slider.value * range.step)
        }
    }
}

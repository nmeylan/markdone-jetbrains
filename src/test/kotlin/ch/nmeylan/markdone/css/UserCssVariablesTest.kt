package ch.nmeylan.markdone.css

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UserCssVariablesTest {
    private val selection = CssSelection("ide", true, "default")

    private val css = """
        |:root {
        |  --md-fg: red;
        |}
        |:root[data-md-color-theme='ide'][data-ide-theme='dark'] {
        |  --md-fg: blue;
        |  --md-link: green;
        |}
        |/* a } in a comment */
        |@media print {
        |  :root { --md-fg: gray; }
        |}
        |""".trimMargin()

    private fun variable(name: String): CssVariable = CssVariableCatalog.find(name)!!

    @Test
    fun readsScopedValueOverPlainRootAndIgnoresAtRules() {
        val variables = UserCssVariables.read(css, selection)!!

        assertEquals("blue", variables.shownValue(variable("--md-fg")))
        assertEquals("red", variables.baselineValue(variable("--md-fg")))
        assertEquals("2em", variables.shownValue(variable("--md-h1-size")))
    }

    @Test
    fun applyRemovesScopedDeclarationsAndAppendsTrailingRules() {
        val variables = UserCssVariables.read(css, selection)!!

        val result = variables.apply(
            mapOf(
                "--md-fg" to "red",
                "--md-link" to "#123456",
                "--md-table-cell-min-width" to "150px",
            ),
        )

        val expected = """
            |:root {
            |  --md-fg: red;
            |}
            |:root[data-md-color-theme='ide'][data-ide-theme='dark'] {
            |}
            |/* a } in a comment */
            |@media print {
            |  :root { --md-fg: gray; }
            |}
            |
            |:root[data-md-color-theme='ide'][data-ide-theme='dark'] {
            |  --md-link: #123456;
            |}
            |
            |:root[data-md-style='default'] {
            |  --md-table-cell-min-width: 150px;
            |}
            |""".trimMargin()
        assertEquals(expected, result)
    }

    @Test
    fun syntaxErrorsAndInvalidValuesAreRefused() {
        assertNull(UserCssVariables.read(":root { --md-fg: red; } /* open", selection))
        assertNull(UserCssVariables.read(":root { --md-fg: red; } }", selection))

        assertFalse(UserCssVariables.isValidValue("'Fira Code"))
        assertFalse(UserCssVariables.isValidValue("a/*b"))
        assertTrue(UserCssVariables.isValidValue("'Fira Code', monospace"))
    }
}

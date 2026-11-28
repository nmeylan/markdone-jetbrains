package ch.nmeylan.markdone.css

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.awt.Color
import java.nio.file.Files
import java.nio.file.Path

class CssVariableCatalogTest {
    private val styleCss = Path.of("web/src/style.css")

    @Test
    fun catalogMatchesThemeLayerOfStyleCss() {
        val blocks = themeLayerBlocks(Files.readString(styleCss))
        val base = mdDeclarations(blocks.getValue(":root"))
        val dark = mdDeclarations(blocks.getValue(":root[data-ide-theme='dark']"))
        val tokyo = mdDeclarations(
            blocks.getValue(
                ":root:is([data-md-color-theme='tokyo-night'], [data-md-color-theme='tokyo-storm'], " +
                    "[data-md-color-theme='tokyo-moon'], [data-md-color-theme='tokyo-light'])",
            ),
        )
        val compact = mdDeclarations(blocks.getValue(":root[data-md-style='compact']"))
        val serif = mdDeclarations(blocks.getValue(":root[data-md-style='serif']"))

        val catalogLight = LinkedHashMap<String, String>()
        val catalogDark = LinkedHashMap<String, String>()
        val catalogTokyo = LinkedHashMap<String, String>()
        val catalogCompact = LinkedHashMap<String, String>()
        val catalogSerif = LinkedHashMap<String, String>()
        for (variable in CssVariableCatalog.variables) {
            catalogLight[variable.name] = variable.lightDefault
            variable.darkDefault?.let { catalogDark[variable.name] = it }
            variable.tokyoDefault?.let { catalogTokyo[variable.name] = it }
            variable.compactDefault?.let { catalogCompact[variable.name] = it }
            variable.serifDefault?.let { catalogSerif[variable.name] = it }
            if (variable.kind == CssVariableKind.COLOR) {
                assertTrue("${variable.name} has no Tokyo default", variable.tokyoDefault != null)
            }
        }
        assertEquals(base.keys.toList(), catalogLight.keys.toList())
        assertEquals(base, catalogLight)
        assertEquals(dark, catalogDark)
        assertEquals(tokyo, catalogTokyo)
        assertEquals(compact, catalogCompact)
        assertEquals(serif, catalogSerif)

        val night = blocks.getValue(
            ":root[data-md-color-theme='tokyo-night'], :root[data-md-color-theme='tokyo-storm'], " +
                ":root[data-md-color-theme='tokyo-moon']",
        )
        val expectedPalettes = mapOf(
            "tokyo-night" to tnDeclarations(night),
            "tokyo-storm" to tnDeclarations(night) + tnDeclarations(blocks.getValue(":root[data-md-color-theme='tokyo-storm']")),
            "tokyo-moon" to tnDeclarations(night) + tnDeclarations(blocks.getValue(":root[data-md-color-theme='tokyo-moon']")),
            "tokyo-light" to tnDeclarations(blocks.getValue(":root[data-md-color-theme='tokyo-light']")),
        )
        assertEquals(expectedPalettes, CssVariableCatalog.tokyoPalettes)
    }

    @Test
    fun resolvesDefaultsAndPreviewColorForSelection() {
        val selection = CssSelection("tokyo-moon", ideDark = false, styleId = "serif")
        assertEquals("var(--tn-red)", defaultOf("--md-h1-fg", selection))
        assertEquals("2.2em", defaultOf("--md-h1-size", selection))
        assertEquals("100px", defaultOf("--md-table-cell-min-width", selection))
        val strong = defaultOf("--md-strong-fg", selection)
        assertEquals(Color(0x86e1fc), CssVariableCatalog.previewColor(strong, emptyMap(), selection))
    }

    @Test
    fun parsesAndFormatsSliderValues() {
        val headingSize = slider("--md-h1-size")
        assertEquals("1.25em", headingSize.format(headingSize.parse("1.250em")!!))
        assertNull(slider("--md-max-width").parse("none"))
        val fontSize = slider("--md-font-size")
        val factor = "calc(var(--md-ide-font-size, 14px) * 1.1)"
        assertEquals(factor, fontSize.format(fontSize.parse(factor)!!))
    }

    private fun defaultOf(name: String, selection: CssSelection): String =
        CssVariableCatalog.defaultValue(CssVariableCatalog.find(name)!!, selection)

    private fun slider(name: String): SliderRange = CssVariableCatalog.find(name)!!.slider!!

    /** Declarations per selector (whitespace collapsed) of the theme-layer blocks up to the serif style block. */
    private fun themeLayerBlocks(css: String): Map<String, String> {
        val text = css.replace(Regex("/\\*.*?\\*/", RegexOption.DOT_MATCHES_ALL), "")
        val layerStart = "@layer theme {"
        var position = text.indexOf(layerStart) + layerStart.length
        val blocks = HashMap<String, String>()
        while (true) {
            val open = text.indexOf('{', position)
            val close = text.indexOf('}', open)
            val selector = text.substring(position, open).trim().replace(Regex("\\s+"), " ")
            blocks[selector] = text.substring(open + 1, close)
            position = close + 1
            if (selector == ":root[data-md-style='serif']") return blocks
        }
    }

    private fun mdDeclarations(body: String): Map<String, String> = declarations(body, "--md-")

    private fun tnDeclarations(body: String): Map<String, String> = declarations(body, "--tn-")

    private fun declarations(body: String, prefix: String): Map<String, String> {
        val result = LinkedHashMap<String, String>()
        for (line in body.lines()) {
            val declaration = line.trim()
            if (!declaration.startsWith(prefix)) continue
            val colon = declaration.indexOf(':')
            result[declaration.substring(0, colon)] = declaration.substring(colon + 1).removeSuffix(";").trim()
        }
        return result
    }
}

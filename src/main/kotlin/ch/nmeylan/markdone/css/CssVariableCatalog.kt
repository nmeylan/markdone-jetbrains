package ch.nmeylan.markdone.css

import java.awt.Color
import java.math.BigDecimal
import java.math.RoundingMode
import kotlin.math.abs
import kotlin.math.roundToInt

/** Value type of a page CSS variable: [COLOR] is scoped to the colour theme, the others to the style. */
enum class CssVariableKind { COLOR, LENGTH, NUMBER, TEXT }

enum class CssVariableGroup(val label: String) {
    TEXT_AND_PAGE("Text & page"),
    COLORS("Colours"),
    HEADINGS("Headings"),
    CODE("Code"),
    TABLE("Table"),
}

/** Colour theme id, IDE dark flag and style id selected for the page. */
class CssSelection(val colorThemeId: String, val ideDark: Boolean, val styleId: String) {
    /** Selector of the user rule for colour variables; the `ide` theme has one per IDE light or dark theme. */
    val colorSelector: String
        get() {
            val theme = ":root[data-md-color-theme='$colorThemeId']"
            if (colorThemeId != "ide") return theme
            return theme + "[data-ide-theme='" + (if (ideDark) "dark" else "light") + "']"
        }

    val styleSelector: String
        get() = ":root[data-md-style='$styleId']"

    fun selectorOf(kind: CssVariableKind): String =
        if (kind == CssVariableKind.COLOR) colorSelector else styleSelector
}

/** Slider of a variable: the written value is [prefix] + number + [suffix], the number in [minimum]..[maximum]. */
class SliderRange(
    val minimum: Double,
    val maximum: Double,
    val step: Double,
    val prefix: String,
    val suffix: String,
) {
    /** Number of [text] when it has the written form and is in range, else null. */
    fun parse(text: String): Double? {
        val trimmed = text.trim()
        if (!trimmed.startsWith(prefix) || !trimmed.endsWith(suffix) || trimmed.length < prefix.length + suffix.length) {
            return null
        }
        val number = trimmed.substring(prefix.length, trimmed.length - suffix.length).toDoubleOrNull() ?: return null
        if (number.isNaN() || number < minimum || number > maximum) return null
        return number
    }

    /** Written value of [number], rounded to the step, without trailing zeros. */
    fun format(number: Double): String {
        val decimals = maxOf(0, BigDecimal.valueOf(step).stripTrailingZeros().scale())
        val rounded = BigDecimal.valueOf(number).setScale(decimals, RoundingMode.HALF_UP).stripTrailingZeros()
        return prefix + rounded.toPlainString() + suffix
    }
}

/**
 * Theme-layer variable of `web/src/style.css` that user CSS can override. Defaults are stored as written there;
 * a null default means the block does not set the variable.
 */
class CssVariable(
    val name: String,
    val label: String,
    val group: CssVariableGroup,
    val kind: CssVariableKind,
    val lightDefault: String,
    val darkDefault: String? = null,
    val tokyoDefault: String? = null,
    val compactDefault: String? = null,
    val serifDefault: String? = null,
    val slider: SliderRange? = null,
)

/** The `--md-*` variables of the page theme layer, in `style.css` order, and the Tokyo `--tn-*` palettes. */
object CssVariableCatalog {
    private const val FONT_SIZE_PREFIX = "calc(var(--md-ide-font-size, 14px) * "
    private const val MAXIMUM_VAR_DEPTH = 32

    private fun pixels(maximum: Double, step: Double) = SliderRange(0.0, maximum, step, "", "px")
    private fun ems(minimum: Double, maximum: Double) = SliderRange(minimum, maximum, 0.05, "", "em")
    private fun lineHeight() = SliderRange(1.0, 3.0, 0.05, "", "")

    private val text = CssVariableGroup.TEXT_AND_PAGE
    private val colors = CssVariableGroup.COLORS
    private val headings = CssVariableGroup.HEADINGS
    private val code = CssVariableGroup.CODE
    private val table = CssVariableGroup.TABLE
    private val color = CssVariableKind.COLOR
    private val length = CssVariableKind.LENGTH
    private val number = CssVariableKind.NUMBER
    private val free = CssVariableKind.TEXT

    val variables: List<CssVariable> = listOf(
        CssVariable(
            "--md-font-body", "Body font", text, free, "var(--md-ide-font, system-ui, sans-serif)",
            serifDefault = "Charter, 'Bitstream Charter', 'Iowan Old Style', Georgia, Cambria, 'Noto Serif', 'DejaVu Serif', serif",
        ),
        CssVariable("--md-font-mono", "Code font", text, free, "ui-monospace, 'JetBrains Mono', monospace"),
        CssVariable(
            "--md-font-size", "Font size", text, length, "var(--md-ide-font-size, 14px)",
            compactDefault = "calc(var(--md-ide-font-size, 14px) * 0.93)",
            serifDefault = "calc(var(--md-ide-font-size, 14px) * 1.15)",
            slider = SliderRange(0.5, 2.0, 0.05, FONT_SIZE_PREFIX, ")"),
        ),
        CssVariable(
            "--md-line-height", "Line height", text, number, "1.8",
            compactDefault = "1.4", serifDefault = "1.75", slider = lineHeight(),
        ),
        CssVariable(
            "--md-code-line-height", "Code line height", code, number, "1.6",
            compactDefault = "1.4", serifDefault = "1.75", slider = lineHeight(),
        ),
        CssVariable(
            "--md-max-width", "Maximum width", text, length, "none",
            compactDefault = "1100px", serifDefault = "720px", slider = pixels(2000.0, 10.0),
        ),
        CssVariable("--md-fg", "Text color", colors, color, "#1f2328", "#c0caf5", "var(--tn-fg)"),
        CssVariable("--md-bg", "Background color", colors, color, "#ffffff", "#1a1b26", "var(--tn-bg)"),
        CssVariable("--md-accent", "Accent color", colors, color, "#0969da", "#7aa2f7", "var(--tn-accent)"),
        CssVariable("--md-muted", "Muted text color", colors, color, "#59636e", "#a9b1d6", "var(--tn-fg-dark)"),
        CssVariable("--md-heading-fg", "Heading color", headings, color, "#0969da", "#7aa2f7", "var(--tn-blue)"),
        CssVariable("--md-h1-fg", "Heading 1 color", headings, color, "#0550ae", "var(--md-heading-fg)", "var(--tn-red)"),
        CssVariable("--md-h2-fg", "Heading 2 color", headings, color, "#8250df", "var(--md-heading-fg)", "var(--tn-yellow)"),
        CssVariable("--md-h3-fg", "Heading 3 color", headings, color, "#116329", "var(--md-heading-fg)", "var(--tn-green)"),
        CssVariable("--md-h4-fg", "Heading 4 color", headings, color, "#953800", "var(--md-heading-fg)", "var(--tn-cyan)"),
        CssVariable("--md-h5-fg", "Heading 5 color", headings, color, "#0e7490", "var(--md-heading-fg)", "var(--tn-blue)"),
        CssVariable("--md-h6-fg", "Heading 6 color", headings, color, "#59636e", "var(--md-muted)", "var(--tn-magenta)"),
        CssVariable("--md-strong-fg", "Bold text color", colors, color, "currentColor", tokyoDefault = "var(--tn-cyan)"),
        CssVariable("--md-em-fg", "Italic text color", colors, color, "currentColor", tokyoDefault = "var(--tn-cyan)"),
        CssVariable(
            "--md-table-header-bg", "Table header background", table, color, "#eaeef2",
            "var(--md-code-bg)", "var(--tn-bg-dark2)",
        ),
        CssVariable(
            "--md-table-cell-min-width", "Table cell minimum width", table, length, "100px",
            slider = pixels(400.0, 1.0),
        ),
        CssVariable("--md-heading-font", "Heading font", headings, free, "var(--md-font-body)"),
        CssVariable(
            "--md-heading-weight", "Heading weight", headings, number, "600",
            serifDefault = "700", slider = SliderRange(100.0, 900.0, 100.0, "", ""),
        ),
        CssVariable("--md-h1-size", "Heading 1 size", headings, length, "2em", compactDefault = "1.5em", serifDefault = "2.2em", slider = ems(0.5, 4.0)),
        CssVariable("--md-h2-size", "Heading 2 size", headings, length, "1.5em", compactDefault = "1.3em", serifDefault = "1.7em", slider = ems(0.5, 4.0)),
        CssVariable("--md-h3-size", "Heading 3 size", headings, length, "1.25em", compactDefault = "1.15em", serifDefault = "1.35em", slider = ems(0.5, 4.0)),
        CssVariable("--md-h4-size", "Heading 4 size", headings, length, "1.1em", compactDefault = "1.05em", serifDefault = "1.15em", slider = ems(0.5, 4.0)),
        CssVariable("--md-h5-size", "Heading 5 size", headings, length, "1em", slider = ems(0.5, 4.0)),
        CssVariable("--md-h6-size", "Heading 6 size", headings, length, "1em", slider = ems(0.5, 4.0)),
        CssVariable("--md-heading-space", "Space above headings", headings, length, "0px", serifDefault = "0.5em", slider = ems(0.0, 3.0)),
        CssVariable(
            "--md-content-padding", "Content padding", text, free, "16px 32px 64px",
            compactDefault = "8px 20px 32px", serifDefault = "32px 40px 96px",
        ),
        CssVariable("--md-code-bg", "Code background", code, color, "#f6f8fa", "#16161e", "var(--tn-bg-highlight-dark)"),
        CssVariable("--md-border", "Border color", colors, color, "#d1d9e0", "#292e42", "var(--tn-bg-highlight)"),
        CssVariable("--md-link", "Link color", colors, color, "#0969da", "#7aa2f7", "var(--tn-magenta)"),
        CssVariable("--md-marker", "Markup marker color", colors, color, "#6e7781", "#565f89", "var(--tn-comment)"),
        CssVariable("--md-line-number", "Line number color", colors, color, "#8c959f", "#3b4261", "var(--tn-comment)"),
        CssVariable("--md-line-number-caret", "Caret line number color", colors, color, "#57606a", "#737aa2", "var(--tn-fg)"),
        CssVariable("--md-error", "Error color", colors, color, "#cf222e", "#f7768e", "var(--tn-red1)"),
        CssVariable("--md-note-range-background", "Note range background", colors, color, "#fff8c5", "#2b2f45", "var(--tn-bg-highlight)"),
        CssVariable("--md-code-keyword", "Code keyword color", code, color, "#cf222e", "#bb9af7", "var(--tn-magenta)"),
        CssVariable("--md-code-string", "Code string color", code, color, "#0a3069", "#9ece6a", "var(--tn-green)"),
        CssVariable("--md-code-comment", "Code comment color", code, color, "#6e7781", "#565f89", "var(--tn-comment)"),
        CssVariable("--md-code-number", "Code number color", code, color, "#0550ae", "#ff9e64", "var(--tn-orange)"),
        CssVariable("--md-code-type", "Code type color", code, color, "#953800", "#2ac3de", "var(--tn-yellow)"),
        CssVariable("--md-code-attr", "Code attribute color", code, color, "#8250df", "#7aa2f7", "var(--tn-blue)"),
        CssVariable("--md-code-meta", "Code meta color", code, color, "#116329", "#89ddff", "var(--tn-teal)"),
    )

    private val tokyoNightPalette: Map<String, String> = linkedMapOf(
        "--tn-bg" to "#1a1b26",
        "--tn-bg-dark" to "#16161e",
        "--tn-bg-dark2" to "#121218",
        "--tn-bg-highlight" to "#292e42",
        "--tn-bg-highlight-dark" to "#24283b",
        "--tn-fg" to "#c0caf5",
        "--tn-fg-dark" to "#a9b1d6",
        "--tn-comment" to "#565f89",
        "--tn-blue0" to "#3d59a1",
        "--tn-blue" to "#7aa2f7",
        "--tn-cyan" to "#7dcfff",
        "--tn-magenta" to "#bb9af7",
        "--tn-orange" to "#ff9e64",
        "--tn-yellow" to "#e0af68",
        "--tn-green" to "#9ece6a",
        "--tn-teal" to "#1abc9c",
        "--tn-red" to "#ff757f",
        "--tn-red1" to "#db4b4b",
        "--tn-accent" to "hsl(202 100% 75%)",
        "--tn-selection" to "rgb(61 89 161 / 0.6)",
        "--tn-match" to "rgb(255 158 100 / 0.25)",
        "--tn-match-selected" to "rgb(255 158 100 / 0.5)",
    )

    private val tokyoStormOverrides: Map<String, String> = linkedMapOf(
        "--tn-bg" to "#24283b",
        "--tn-bg-dark" to "#1f2335",
        "--tn-bg-dark2" to "#1b1e2d",
        "--tn-bg-highlight-dark" to "#1f2335",
    )

    private val tokyoMoonOverrides: Map<String, String> = linkedMapOf(
        "--tn-bg" to "#222436",
        "--tn-bg-dark" to "#1e2030",
        "--tn-bg-dark2" to "#191b29",
        "--tn-bg-highlight" to "#2f334d",
        "--tn-bg-highlight-dark" to "#1e2030",
        "--tn-fg" to "#c8d3f5",
        "--tn-fg-dark" to "#828bb8",
        "--tn-comment" to "#828bb8",
        "--tn-blue" to "#82aaff",
        "--tn-cyan" to "#86e1fc",
        "--tn-magenta" to "#c099ff",
        "--tn-orange" to "#ff966c",
        "--tn-yellow" to "#ffc777",
        "--tn-green" to "#c3e88d",
        "--tn-red1" to "#c53b53",
    )

    private val tokyoLightPalette: Map<String, String> = linkedMapOf(
        "--tn-bg" to "#d5d6db",
        "--tn-bg-dark" to "#cbccd1",
        "--tn-bg-dark2" to "#bcbdc2",
        "--tn-bg-highlight" to "#dcdee2",
        "--tn-bg-highlight-dark" to "#c3c5c9",
        "--tn-fg" to "#343b58",
        "--tn-fg-dark" to "#272e4b",
        "--tn-comment" to "#9699a3",
        "--tn-blue0" to "#27477d",
        "--tn-blue" to "#34548a",
        "--tn-cyan" to "#0f4b6e",
        "--tn-magenta" to "#5a4a78",
        "--tn-orange" to "#965027",
        "--tn-yellow" to "#8f5e15",
        "--tn-green" to "#33635c",
        "--tn-teal" to "#166775",
        "--tn-red" to "#8c4351",
        "--tn-red1" to "#732a38",
        "--tn-accent" to "hsl(202 86% 43%)",
        "--tn-selection" to "rgb(39 71 125 / 0.3)",
        "--tn-match" to "rgb(150 80 39 / 0.25)",
        "--tn-match-selected" to "rgb(150 80 39 / 0.5)",
    )

    /** `--tn-*` palette per Tokyo colour theme id. */
    val tokyoPalettes: Map<String, Map<String, String>> = linkedMapOf(
        "tokyo-night" to tokyoNightPalette,
        "tokyo-storm" to tokyoNightPalette + tokyoStormOverrides,
        "tokyo-moon" to tokyoNightPalette + tokyoMoonOverrides,
        "tokyo-light" to tokyoLightPalette,
    )

    private val variablesByName: Map<String, CssVariable> = indexByName()

    private fun indexByName(): Map<String, CssVariable> {
        val index = HashMap<String, CssVariable>()
        for (variable in variables) index[variable.name] = variable
        return index
    }

    fun find(name: String): CssVariable? = variablesByName[name]

    /** Built-in value of [variable] for [selection], as written in `style.css`. */
    fun defaultValue(variable: CssVariable, selection: CssSelection): String {
        if (variable.kind == CssVariableKind.COLOR) {
            if (variable.tokyoDefault != null && tokyoPalettes.containsKey(selection.colorThemeId)) return variable.tokyoDefault
            if (selection.ideDark && variable.darkDefault != null) return variable.darkDefault
            return variable.lightDefault
        }
        val styleDefault = when (selection.styleId) {
            "compact" -> variable.compactDefault
            "serif" -> variable.serifDefault
            else -> null
        }
        return styleDefault ?: variable.lightDefault
    }

    /**
     * Preview colour of [value]: `var(--md-*)` resolves through [shownValues], `var(--tn-*)` through the palette of
     * the selected Tokyo theme, `currentColor` as `--md-fg`. Null when the value is no colour or refers to itself.
     */
    fun previewColor(value: String, shownValues: Map<String, String>, selection: CssSelection): Color? {
        val palette = tokyoPalettes[selection.colorThemeId] ?: emptyMap()
        val visited = HashSet<String>()
        var current = value.trim()
        while (visited.size <= MAXIMUM_VAR_DEPTH) {
            val name = referencedName(current) ?: return parseColor(current)
            if (!visited.add(name)) return null
            val next = if (name.startsWith("--tn-")) palette[name] else shownValues[name]
            current = next?.trim() ?: return null
        }
        return null
    }

    private fun referencedName(value: String): String? {
        if (value.equals("currentColor", ignoreCase = true)) return "--md-fg"
        if (!value.startsWith("var(") || !value.endsWith(")")) return null
        return value.substring(4, value.length - 1).substringBefore(',').trim()
    }

    private fun parseColor(value: String): Color? {
        val lower = value.lowercase()
        if (lower.startsWith("#")) return parseHex(lower.substring(1))
        if (lower.startsWith("rgb(") || lower.startsWith("rgba(")) return parseRgb(functionArguments(lower) ?: return null)
        if (lower.startsWith("hsl(") || lower.startsWith("hsla(")) return parseHsl(functionArguments(lower) ?: return null)
        return null
    }

    private fun parseHex(digits: String): Color? {
        val expanded = when (digits.length) {
            3 -> "${digits[0]}${digits[0]}${digits[1]}${digits[1]}${digits[2]}${digits[2]}"
            6 -> digits
            else -> return null
        }
        val rgb = expanded.toIntOrNull(16) ?: return null
        return Color(rgb)
    }

    /** Arguments of `name(a, b, c / d)` or `name(a b c / d)`, or null when not 3 or 4. */
    private fun functionArguments(value: String): List<String>? {
        if (!value.endsWith(")")) return null
        val inside = value.substring(value.indexOf('(') + 1, value.length - 1)
        val parts = inside.replace(',', ' ').replace('/', ' ').trim().split(Regex("\\s+"))
        if (parts.size != 3 && parts.size != 4) return null
        return parts
    }

    private fun parseRgb(arguments: List<String>): Color? {
        val red = channel(arguments[0]) ?: return null
        val green = channel(arguments[1]) ?: return null
        val blue = channel(arguments[2]) ?: return null
        val alpha = alpha(arguments) ?: return null
        return Color(red, green, blue, alpha)
    }

    private fun parseHsl(arguments: List<String>): Color? {
        val hue = arguments[0].removeSuffix("deg").toDoubleOrNull() ?: return null
        val saturation = percent(arguments[1]) ?: return null
        val lightness = percent(arguments[2]) ?: return null
        val alpha = alpha(arguments) ?: return null
        val chroma = (1 - abs(2 * lightness - 1)) * saturation
        val sector = ((hue % 360 + 360) % 360) / 60
        val second = chroma * (1 - abs(sector % 2 - 1))
        val offset = lightness - chroma / 2
        val red: Double
        val green: Double
        val blue: Double
        when (sector.toInt()) {
            0 -> { red = chroma; green = second; blue = 0.0 }
            1 -> { red = second; green = chroma; blue = 0.0 }
            2 -> { red = 0.0; green = chroma; blue = second }
            3 -> { red = 0.0; green = second; blue = chroma }
            4 -> { red = second; green = 0.0; blue = chroma }
            else -> { red = chroma; green = 0.0; blue = second }
        }
        return Color(toByte(red + offset), toByte(green + offset), toByte(blue + offset), alpha)
    }

    private fun channel(text: String): Int? {
        if (text.endsWith("%")) return percent(text)?.let { toByte(it) }
        val number = text.toDoubleOrNull() ?: return null
        return number.roundToInt().coerceIn(0, 255)
    }

    /** Alpha channel 0..255 from the fourth argument, opaque when there is none. */
    private fun alpha(arguments: List<String>): Int? {
        if (arguments.size < 4) return 255
        val text = arguments[3]
        val fraction = if (text.endsWith("%")) percent(text) else text.toDoubleOrNull()
        return fraction?.let { toByte(it) }
    }

    private fun percent(text: String): Double? {
        val number = text.removeSuffix("%").toDoubleOrNull() ?: return null
        return (number / 100).coerceIn(0.0, 1.0)
    }

    private fun toByte(fraction: Double): Int = (fraction * 255).roundToInt().coerceIn(0, 255)
}

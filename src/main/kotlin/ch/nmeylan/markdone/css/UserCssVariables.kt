package ch.nmeylan.markdone.css

/** Declaration of a rule body; [end] is after its `;`, or after its value when [terminated] is false. */
private class CssDeclaration(
    val name: String,
    val value: String,
    val start: Int,
    val end: Int,
    val terminated: Boolean,
)

/** Top-level rule; [selector] is normalized, empty for a statement without block. */
private class CssRule(val selector: String, val closeIndex: Int, val declarations: List<CssDeclaration>)

/** Replaces `start until end` of the text by [replacement]. */
private class TextEdit(val start: Int, val end: Int, val replacement: String)

/** Tokenizer that skips comments and strings and reads the top-level rules with their declarations. */
private class CssParser(private val text: String) {

    /** Top-level rules of the text, or null on unbalanced braces, an unclosed comment or string, a trailing `\`. */
    fun parse(): List<CssRule>? {
        val rules = ArrayList<CssRule>()
        var index = 0
        var preludeStart = -1
        while (index < text.length) {
            val character = text[index]
            if (isCommentStart(index)) {
                index = skipComment(index)
                if (index < 0) return null
                continue
            }
            if (isQuoteOrEscape(character)) {
                if (preludeStart < 0) preludeStart = index
                index = skipQuoteOrEscape(index)
                if (index < 0) return null
                continue
            }
            when (character) {
                '{' -> {
                    val rule = parseRule(if (preludeStart < 0) index else preludeStart, index) ?: return null
                    rules.add(rule)
                    index = rule.closeIndex
                    preludeStart = -1
                }
                '}' -> return null
                ';' -> {
                    rules.add(CssRule("", -1, emptyList()))
                    preludeStart = -1
                }
                else -> if (preludeStart < 0 && !character.isWhitespace()) preludeStart = index
            }
            index++
        }
        if (preludeStart >= 0) rules.add(CssRule("", -1, emptyList()))
        return rules
    }

    private fun parseRule(preludeStart: Int, openIndex: Int): CssRule? {
        val declarations = ArrayList<CssDeclaration>()
        var index = openIndex + 1
        var segmentStart = index
        var depth = 0
        while (index < text.length) {
            val character = text[index]
            if (isCommentStart(index)) {
                index = skipComment(index)
                if (index < 0) return null
                continue
            }
            if (isQuoteOrEscape(character)) {
                index = skipQuoteOrEscape(index)
                if (index < 0) return null
                continue
            }
            when (character) {
                '{' -> depth++
                '}' -> {
                    if (depth == 0) {
                        addDeclaration(declarations, segmentStart, index, false)
                        return CssRule(normalizeSelector(text.substring(preludeStart, openIndex)), index, declarations)
                    }
                    depth--
                    // A nested block is no declaration: the next segment starts after it.
                    if (depth == 0) segmentStart = index + 1
                }
                ';' -> if (depth == 0) {
                    addDeclaration(declarations, segmentStart, index, true)
                    segmentStart = index + 1
                }
            }
            index++
        }
        return null
    }

    private fun addDeclaration(declarations: MutableList<CssDeclaration>, segmentStart: Int, segmentEnd: Int, terminated: Boolean) {
        val start = skipBlank(segmentStart, segmentEnd)
        if (start >= segmentEnd) return
        var contentEnd = segmentEnd
        while (contentEnd > start && text[contentEnd - 1].isWhitespace()) contentEnd--
        val colon = text.indexOf(':', start)
        val name: String
        val value: String
        if (colon < 0 || colon >= contentEnd) {
            name = text.substring(start, contentEnd)
            value = ""
        } else {
            name = text.substring(start, colon).trim()
            value = text.substring(colon + 1, contentEnd).trim()
        }
        val end = if (terminated) segmentEnd + 1 else contentEnd
        declarations.add(CssDeclaration(name, value, start, end, terminated))
    }

    /** First index from [from] that is no whitespace and no comment, at most [to]. */
    private fun skipBlank(from: Int, to: Int): Int {
        var index = from
        while (index < to) {
            if (text[index].isWhitespace()) {
                index++
            } else if (isCommentStart(index)) {
                index = skipComment(index)
            } else {
                return index
            }
        }
        return to
    }

    private fun isCommentStart(index: Int): Boolean =
        text[index] == '/' && index + 1 < text.length && text[index + 1] == '*'

    /** Index after the comment at [index], or -1 when it is not closed. */
    private fun skipComment(index: Int): Int {
        val end = text.indexOf("*/", index + 2)
        return if (end < 0) -1 else end + 2
    }

    private fun isQuoteOrEscape(character: Char): Boolean = character == '"' || character == '\'' || character == '\\'

    /** Index after the escape or string at [index], or -1 when it is not closed. */
    private fun skipQuoteOrEscape(index: Int): Int {
        if (text[index] == '\\') return if (index + 1 < text.length) index + 2 else -1
        val quote = text[index]
        var current = index + 1
        while (current < text.length) {
            val character = text[current]
            if (character == '\\') {
                current += 2
                continue
            }
            if (character == quote) return current + 1
            current++
        }
        return -1
    }

    /** Selector without comments, whitespace collapsed, `"` as `'`. */
    private fun normalizeSelector(prelude: String): String {
        val builder = StringBuilder(prelude.length)
        var index = 0
        while (index < prelude.length) {
            val character = prelude[index]
            if (character == '/' && index + 1 < prelude.length && prelude[index + 1] == '*') {
                index = prelude.indexOf("*/", index + 2) + 2
                appendSpace(builder)
                continue
            }
            if (character.isWhitespace()) {
                appendSpace(builder)
            } else {
                builder.append(if (character == '"') '\'' else character)
            }
            index++
        }
        return builder.toString().trim()
    }

    private fun appendSpace(builder: StringBuilder) {
        if (builder.isNotEmpty() && builder[builder.length - 1] != ' ') builder.append(' ')
    }
}

/**
 * Page CSS variables set in the global CSS for a [selection]: read from the top-level plain `:root` rules and the
 * rules with the selection's colour or style selector, and written back into the scoped rules.
 */
class UserCssVariables private constructor(
    private val css: String,
    private val rules: List<CssRule>,
    private val selection: CssSelection,
) {
    private val rootValues = valuesOf(ROOT_SELECTOR)
    private val colorValues = valuesOf(selection.colorSelector)
    private val styleValues = valuesOf(selection.styleSelector)

    private fun valuesOf(selector: String): Map<String, String> {
        val values = HashMap<String, String>()
        for (rule in rules) {
            if (rule.selector != selector) continue
            for (declaration in rule.declarations) values[declaration.name] = declaration.value
        }
        return values
    }

    /** Scoped value, else plain `:root` value, else the built-in default. */
    fun shownValue(variable: CssVariable): String {
        val scoped = if (variable.kind == CssVariableKind.COLOR) colorValues else styleValues
        return scoped[variable.name] ?: baselineValue(variable)
    }

    /** Value without the scoped rule: plain `:root` value, else the built-in default. */
    fun baselineValue(variable: CssVariable): String =
        rootValues[variable.name] ?: CssVariableCatalog.defaultValue(variable, selection)

    /**
     * CSS with [changedValues] (variable name to value) written: the scoped declarations of each changed variable
     * are removed, and a value that differs from the baseline goes into the trailing rule of its scope.
     */
    fun apply(changedValues: Map<String, String>): String {
        val edits = ArrayList<TextEdit>()
        val removed = HashSet<CssDeclaration>()
        val colorLines = StringBuilder()
        val styleLines = StringBuilder()
        for (variable in CssVariableCatalog.variables) {
            val value = changedValues[variable.name]?.trim() ?: continue
            removeDeclarations(variable.name, selection.selectorOf(variable.kind), edits, removed)
            if (value == baselineValue(variable).trim()) continue
            val lines = if (variable.kind == CssVariableKind.COLOR) colorLines else styleLines
            lines.append("  ").append(variable.name).append(": ").append(value).append(";\n")
        }
        val appended = StringBuilder()
        writeLines(selection.colorSelector, colorLines, edits, removed, appended)
        writeLines(selection.styleSelector, styleLines, edits, removed, appended)
        if (appended.isNotEmpty()) edits.add(TextEdit(css.length, css.length, appended.toString()))
        return applyEdits(edits)
    }

    private fun removeDeclarations(name: String, selector: String, edits: MutableList<TextEdit>, removed: MutableSet<CssDeclaration>) {
        for (rule in rules) {
            if (rule.selector != selector) continue
            for (declaration in rule.declarations) {
                if (declaration.name != name) continue
                removed.add(declaration)
                edits.add(removalOf(declaration))
            }
        }
    }

    /** Removes the whole line when the declaration is alone on it. */
    private fun removalOf(declaration: CssDeclaration): TextEdit {
        val lineStart = css.lastIndexOf('\n', declaration.start - 1) + 1
        val newline = css.indexOf('\n', declaration.end)
        val contentEnd = if (newline < 0) css.length else newline
        if (isBlank(lineStart, declaration.start) && isBlank(declaration.end, contentEnd)) {
            return TextEdit(lineStart, if (newline < 0) css.length else newline + 1, "")
        }
        return TextEdit(declaration.start, declaration.end, "")
    }

    private fun writeLines(
        selector: String,
        lines: CharSequence,
        edits: MutableList<TextEdit>,
        removed: Set<CssDeclaration>,
        appended: StringBuilder,
    ) {
        if (lines.isEmpty()) return
        val rule = trailingRule(selector)
        if (rule != null) {
            insertIntoRule(rule, lines, edits, removed)
            return
        }
        if (appended.isEmpty() && css.isNotEmpty() && !css.endsWith('\n')) appended.append('\n')
        if (appended.isNotEmpty() || css.isNotEmpty()) appended.append('\n')
        appended.append(selector).append(" {\n").append(lines).append("}\n")
    }

    /** Last rule with [selector] when only rules with the selection's scoped selectors come after it. */
    private fun trailingRule(selector: String): CssRule? {
        for (index in rules.indices.reversed()) {
            val rule = rules[index]
            if (rule.selector == selector) return rule
            if (rule.selector != selection.colorSelector && rule.selector != selection.styleSelector) return null
        }
        return null
    }

    private fun insertIntoRule(rule: CssRule, lines: CharSequence, edits: MutableList<TextEdit>, removed: Set<CssDeclaration>) {
        val last = rule.declarations.lastOrNull()
        if (last != null && !last.terminated && last !in removed) edits.add(TextEdit(last.end, last.end, ";"))
        val close = rule.closeIndex
        val lineStart = css.lastIndexOf('\n', close - 1) + 1
        if (isBlank(lineStart, close)) {
            edits.add(TextEdit(lineStart, lineStart, lines.toString()))
        } else {
            edits.add(TextEdit(close, close, "\n" + lines))
        }
    }

    private fun isBlank(from: Int, to: Int): Boolean {
        for (index in from until to) {
            if (!css[index].isWhitespace()) return false
        }
        return true
    }

    /** Edits at the same position keep their list order. */
    private fun applyEdits(edits: MutableList<TextEdit>): String {
        edits.sortWith(compareBy<TextEdit> { it.start }.thenBy { it.end })
        val builder = StringBuilder(css.length + 256)
        var cursor = 0
        for (edit in edits) {
            if (edit.start > cursor) builder.append(css, cursor, edit.start)
            builder.append(edit.replacement)
            cursor = maxOf(cursor, edit.end)
        }
        builder.append(css, cursor, css.length)
        return builder.toString()
    }

    companion object {
        private const val ROOT_SELECTOR = ":root"

        /** Variables of [css] for [selection], or null when [css] has a syntax error. */
        fun read(css: String, selection: CssSelection): UserCssVariables? {
            val rules = CssParser(css).parse() ?: return null
            return UserCssVariables(css, rules, selection)
        }

        /** False for an empty value, a value with `;`, `{` or `}`, or one that leaves a comment or string open. */
        fun isValidValue(value: String): Boolean {
            if (value.isBlank()) return false
            for (character in value) {
                if (character == ';' || character == '{' || character == '}') return false
            }
            return CssParser("x{--a:$value}").parse() != null
        }
    }
}

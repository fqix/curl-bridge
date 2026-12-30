import { textOrBytes } from './encoding.ts'
import { CurlParseError, type CurlWarning } from './types.ts'

export interface Token {
    value: string
    start: number
    end: number
}

const SIMPLE_ESCAPES: Record<string, string> = {
    a: '\x07',
    b: '\b',
    e: '\x1b',
    E: '\x1b',
    f: '\f',
    n: '\n',
    r: '\r',
    t: '\t',
    v: '\v',
    '\\': '\\',
    "'": "'",
    '"': '"',
    '?': '?'
}

interface Expansion {
    text: string
    /** Is text the value of a variable rather than source text that is kept as is? */
    isValue: boolean
}

export interface TokenizeResult {
    tokens: Token[]
    /** Content of a here-document or here-string */
    stdin?: string
    warnings: CurlWarning[]
}

/** The word after <<, with optional quotes */
const HEREDOC_DELIMITER = /[ \t]*((?:'[^'\n]*'|"[^"\n]*"|\\.|[^\s'"\\|&;<>()])+)/y

/**
 * Split the first command into argv following bash rules.
 * $NAME and ${NAME} are replaced when env has the variable. Other expansions and command
 * substitutions are not run: they are kept as is with a warning.
 */
export function tokenize(
    input: string,
    env: Readonly<Record<string, string | undefined>> = {}
): TokenizeResult {
    const tokens: Token[] = []
    const warnings: CurlWarning[] = []
    const heredocs: { delimiter: string; raw: boolean; stripTabs: boolean; isStdin: boolean }[] = []
    let stdin: string | undefined
    let i = 0
    let value = ''
    let start = -1 // -1 means outside a token, which tells an empty argument from no argument
    let target: 'ignored' | 'stdin' | undefined // the next token belongs to a redirection, not to argv

    const append = (text: string, from: number) => {
        if (start < 0) start = from
        value += text
    }
    const flush = () => {
        if (start >= 0) {
            if (target === undefined) tokens.push({ value, start, end: i })
            else if (target === 'stdin') stdin = `${value}\n`
            target = undefined
        }
        value = ''
        start = -1
    }

    /** Value of an expansion, or its source text with a warning when it is not replaced */
    const resolveExpansion = (text: string, from: number, to: number): Expansion => {
        if (text === '$') return { text, isValue: false }
        const name = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})$/.exec(text)
        const variable = name?.[1] ?? name?.[2]
        const replacement = variable && Object.hasOwn(env, variable) ? env[variable] : undefined
        if (replacement !== undefined) return { text: replacement, isValue: true }
        warnings.push({
            message: variable
                ? `Variable ${text} is kept as is, pass options.env to set it`
                : `Shell expansion ${text} is not evaluated and is kept as is`,
            start: from,
            end: to
        })
        return { text, isValue: false }
    }

    const readExpansion = (): Expansion => {
        const from = i
        i = findExpansionEnd(input, i)
        return resolveExpansion(input.slice(from, i), from, i)
    }

    /** A backslash before a newline continues the line; returns the length to skip */
    const continuationLength = (): number => /^\\(\r?\n)/.exec(input.slice(i, i + 3))?.[0].length ?? 0

    /** Read a here-document; i is at the start of its first line and ends up after the delimiter */
    const readHeredoc = ({ delimiter, raw, stripTabs }: (typeof heredocs)[number]): string => {
        const from = Math.min(i, input.length)
        let text = ''
        /** Where each physical line of text starts in the input */
        const origins: { text: number; input: number }[] = []
        let terminated = false
        while (i < input.length && !terminated) {
            // Like bash, join continued lines before looking for tabs, the delimiter and variables
            let line = ''
            let continued = true
            while (continued && i < input.length) {
                if (stripTabs && line === '') while (input[i] === '\t') i++
                const newline = input.indexOf('\n', i)
                const end = newline < 0 ? input.length : newline + 1
                const physical = input.slice(i, end)
                continued = !raw && endsWithContinuation(physical)
                origins.push({ text: text.length + line.length, input: i })
                line += continued ? physical.replace(/\\\r?\n$/, '') : physical
                i = end
            }
            terminated = line.replace(/\r?\n$/, '') === delimiter
            if (!terminated) text += line
        }
        if (!terminated) {
            warnings.push({
                message: `Here-document is not terminated by ${delimiter}`,
                start: from,
                end: input.length
            })
        }
        if (raw) return text

        let origin = 0
        const locate = (index: number): number => {
            while (origin + 1 < origins.length && origins[origin + 1]!.text <= index) origin++
            return origins[origin]!.input + index - origins[origin]!.text
        }
        // Quotes have no meaning here, only backslashes and expansions
        const special = /\\([$`\\])|[$`]/g
        let out = ''
        let done = 0
        for (let match = special.exec(text); match; match = special.exec(text)) {
            out += text.slice(done, match.index)
            if (match[1]) {
                out += match[1]
            } else {
                const end = findExpansionEnd(text, match.index, locate)
                out += resolveExpansion(text.slice(match.index, end), locate(match.index), locate(end)).text
                special.lastIndex = end
            }
            done = special.lastIndex
        }
        return out + text.slice(done)
    }

    while (i < input.length) {
        const c = input[i]!
        const from = i

        if (c === "'") {
            const end = input.indexOf("'", i + 1)
            if (end < 0) throw new CurlParseError('Unterminated single quote', from, input.length)
            append(input.slice(i + 1, end), from)
            i = end + 1
        } else if (c === '$' && input[i + 1] === "'") {
            const quoted = readAnsiC(input, i)
            append(quoted.value, from)
            i = quoted.end
        } else if (c === '"' || (c === '$' && input[i + 1] === '"')) {
            i += c === '$' ? 2 : 1
            append('', from)
            while (input[i] !== '"') {
                if (i >= input.length) {
                    throw new CurlParseError('Unterminated double quote', from, input.length)
                }
                const skip = continuationLength()
                if (skip) {
                    i += skip
                } else if (input[i] === '\\' && /[$`"\\]/.test(input[i + 1] ?? '')) {
                    value += input[i + 1]
                    i += 2
                } else if (input[i] === '$' || input[i] === '`') {
                    value += readExpansion().text
                } else {
                    value += input[i++]
                }
            }
            i++
        } else if (c === '\\') {
            const skip = continuationLength()
            if (!skip) append(input[i + 1] ?? '', from)
            i += skip || 2
        } else if (c === '$' || c === '`') {
            const { text, isValue } = readExpansion()
            // An unquoted value is split at blanks, and creates no argument when it is empty
            const words = isValue && target !== 'stdin' ? text.split(/[ \t\n]+/) : [text]
            words.forEach((word, index) => {
                if (index > 0) flush()
                if (word) append(word, from)
            })
        } else if (c === ' ' || c === '\t' || c === '\r') {
            flush()
            i++
        } else if (c === '#' && start < 0) {
            while (i < input.length && input[i] !== '\n') i++
        } else if (c === '<' || c === '>' || (c === '&' && input[i + 1] === '>')) {
            // Redirection: drop the file descriptor before it (2>) and the target after it
            let descriptor = ''
            if (start >= 0 && /^\d+$/.test(input.slice(start, i))) {
                descriptor = value
                value = ''
                start = -1
            } else {
                flush()
            }
            const isStdin = descriptor === '' || descriptor === '0'
            if (input.startsWith('<<<', i)) {
                i += 3
                target = isStdin ? 'stdin' : 'ignored'
            } else if (input.startsWith('<<', i)) {
                const stripTabs = input[i + 2] === '-'
                HEREDOC_DELIMITER.lastIndex = i + (stripTabs ? 3 : 2)
                const word = HEREDOC_DELIMITER.exec(input)?.[1]
                if (!word) throw new CurlParseError('Missing here-document delimiter', from, i + 2)
                i = HEREDOC_DELIMITER.lastIndex
                heredocs.push({
                    delimiter: word.replace(/'([^']*)'|"([^"]*)"|\\(.)/g, '$1$2$3'),
                    raw: /['"\\]/.test(word),
                    stripTabs,
                    isStdin
                })
            } else {
                while (/[<>&|]/.test(input[i] ?? '')) i++
                target = 'ignored'
            }
        } else if (c === '\n' && start < 0 && tokens.length === 0) {
            i++
        } else if (c === '\n' || c === '|' || c === ';' || c === '&') {
            flush()
            let ignored = i
            if (heredocs.length > 0) {
                // The bodies start on the next line, whatever else follows on this one
                let lineEnd = i
                while (lineEnd < input.length && input[lineEnd] !== '\n') {
                    lineEnd += /^\\\r?\n/.exec(input.slice(lineEnd, lineEnd + 3))?.[0].length ?? (input[lineEnd] === '\\' ? 2 : 1)
                }
                const sameLine = /[^\s|;&]/.test(input.slice(i, lineEnd))
                i = lineEnd + 1
                for (const heredoc of heredocs.splice(0)) {
                    const text = readHeredoc(heredoc)
                    if (heredoc.isStdin) stdin = text
                }
                if (!sameLine) ignored = i
            }
            if (/[^\s|;&]/.test(input.slice(ignored))) {
                const hint = c === '&' ? ' (a URL containing & must be quoted)' : ''
                warnings.push({
                    message: `Everything after the first command is ignored${hint}`,
                    start: ignored,
                    end: input.length
                })
            }
            break
        } else if (c === '(' || c === ')') {
            throw new CurlParseError(`Unexpected ${c}, it must be quoted`, i, i + 1)
        } else {
            append(c, from)
            i++
        }
    }
    flush()
    // The input ended on the line of the command, so the here-document has no body
    if (heredocs.length > 0) stdin = readHeredoc(heredocs[0]!)
    return { tokens, warnings, ...(stdin !== undefined && { stdin }) }
}

/** Does the line end with a newline that is escaped by a backslash? */
function endsWithContinuation(line: string): boolean {
    const end = /\r?\n$/.exec(line)?.index ?? -1
    let backslashes = 0
    while (backslashes < end && line[end - 1 - backslashes] === '\\') backslashes++
    return backslashes % 2 === 1
}

/** End of the expansion that starts with $ or a backquote at from; locate maps positions for errors */
function findExpansionEnd(text: string, from: number, locate = (index: number) => index): number {
    const unterminated = (what: string) =>
        new CurlParseError(`Unterminated ${what}`, locate(from), locate(text.length))
    const next = text[from + 1] ?? ''
    let i = from + 1
    if (text[from] === '`') {
        while (i < text.length && text[i] !== '`') i += text[i] === '\\' ? 2 : 1
        if (i >= text.length) throw unterminated('backquote')
        return i + 1
    }
    if (next === '(' || next === '{') {
        const close = next === '(' ? ')' : '}'
        let depth = 0
        do {
            if (i >= text.length) throw unterminated(`$${next}`)
            if (text[i] === next) depth++
            else if (text[i] === close) depth--
            i++
        } while (depth > 0)
        return i
    }
    const variable = /\$(?:[A-Za-z_]\w*|[0-9?*@#!$-])/y
    variable.lastIndex = from
    return from + (variable.exec(text)?.[0].length ?? 1)
}

/** Parse $'...', open points at the $ */
function readAnsiC(input: string, open: number): { value: string; end: number } {
    let i = open + 2
    let value = ''
    let bytes: number[] = [] // \xHH and \nnn are bytes; consecutive ones are decoded together as UTF-8
    const flushBytes = () => {
        if (bytes.length === 0) return
        const text = textOrBytes(Uint8Array.from(bytes))
        if (typeof text !== 'string') {
            throw new CurlParseError("Escapes in $'...' are not valid UTF-8", open, i)
        }
        value += text
        bytes = []
    }

    for (;;) {
        if (i >= input.length) throw new CurlParseError("Unterminated $'", open, input.length)
        const c = input[i]!
        if (c !== '\\') {
            flushBytes()
            i++
            if (c === "'") break
            value += c
            continue
        }
        const rest = input.slice(i + 1, i + 10)
        const byte = /^(?:x([0-9a-fA-F]{1,2})|([0-7]{1,3}))/.exec(rest)
        const unicode = /^(?:u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8}))/.exec(rest)
        const control = /^c(.)/.exec(rest)
        const code = byte
            ? parseInt(byte[1] ?? byte[2]!, byte[1] ? 16 : 8) & 0xff
            : unicode
              ? parseInt(unicode[1] ?? unicode[2]!, 16)
              : control
                ? control[1]!.toUpperCase().charCodeAt(0) & 0x1f
                : undefined
        if (code === 0) {
            throw new CurlParseError('A shell argument cannot contain NUL', i, i + 2)
        }
        if (byte) {
            bytes.push(code!)
        } else {
            flushBytes()
            if (code !== undefined) {
                if (code > 0x10ffff) throw new CurlParseError('Invalid code point', i, i + 10)
                value += String.fromCodePoint(code)
            } else {
                // Unknown escapes keep the backslash
                value += SIMPLE_ESCAPES[rest[0] ?? ''] ?? '\\' + (rest[0] ?? '')
            }
        }
        i += 1 + ((byte ?? unicode ?? control)?.[0].length ?? 1)
    }
    return { value, end: i }
}

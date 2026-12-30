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

/**
 * Split the first command into argv following bash rules.
 * Expansions and command substitutions are not run: they are kept as is with a warning.
 */
export function tokenize(input: string): { tokens: Token[]; warnings: CurlWarning[] } {
    const tokens: Token[] = []
    const warnings: CurlWarning[] = []
    let i = 0
    let value = ''
    let start = -1 // -1 means outside a token, which tells an empty argument from no argument
    let dropNext = false // the next token is a redirection target, not part of argv

    const append = (text: string, from: number) => {
        if (start < 0) start = from
        value += text
    }
    const flush = () => {
        if (start >= 0) {
            if (dropNext) dropNext = false
            else tokens.push({ value, start, end: i })
        }
        value = ''
        start = -1
    }

    /** Read an expansion starting with $ or a backquote and return its source text */
    const readExpansion = (): string => {
        const from = i
        const next = input[i + 1] ?? ''
        if (input[i] === '`') {
            i++
            while (i < input.length && input[i] !== '`') i += input[i] === '\\' ? 2 : 1
            if (i >= input.length) throw new CurlParseError('Unterminated backquote', from, i)
            i++
        } else if (next === '(' || next === '{') {
            const close = next === '(' ? ')' : '}'
            let depth = 0
            i++
            do {
                if (i >= input.length) throw new CurlParseError(`Unterminated $${next}`, from, i)
                if (input[i] === next) depth++
                else if (input[i] === close) depth--
                i++
            } while (depth > 0)
        } else {
            i += /^\$(\w+|[?*@#!$-])/.exec(input.slice(i, i + 256))?.[0].length ?? 1
        }
        const text = input.slice(from, i)
        if (text !== '$') {
            warnings.push({
                message: `Shell expansion ${text} is not evaluated and is kept as is`,
                start: from,
                end: i
            })
        }
        return text
    }

    /** A backslash before a newline continues the line; returns the length to skip */
    const continuationLength = (): number => /^\\(\r?\n)/.exec(input.slice(i, i + 3))?.[0].length ?? 0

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
                    value += readExpansion()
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
            append(readExpansion(), from)
        } else if (c === ' ' || c === '\t' || c === '\r') {
            flush()
            i++
        } else if (c === '#' && start < 0) {
            while (i < input.length && input[i] !== '\n') i++
        } else if (c === '<' || c === '>' || (c === '&' && input[i + 1] === '>')) {
            // Redirection: drop the file descriptor before it (2>) and the target after it
            if (start >= 0 && /^\d+$/.test(input.slice(start, i))) {
                value = ''
                start = -1
            } else {
                flush()
            }
            while (/[<>&|]/.test(input[i] ?? '')) i++
            dropNext = true
        } else if (c === '\n' && start < 0 && tokens.length === 0) {
            i++
        } else if (c === '\n' || c === '|' || c === ';' || c === '&') {
            flush()
            if (/[^\s|;&]/.test(input.slice(i))) {
                const hint = c === '&' ? ' (a URL containing & must be quoted)' : ''
                warnings.push({
                    message: `Everything after the first command is ignored${hint}`,
                    start: i,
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
    return { tokens, warnings }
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

import { CURL_OPTIONS, type OptionKind } from './options.generated.ts'
import type { Token } from './tokenize.ts'
import { CurlParseError } from './types.ts'

export interface Arg {
    /** Long option name; positional arguments are recorded as url */
    name: string
    /** Only meaningful for options that take a value, empty otherwise */
    value: string
    /** Whether a boolean option is turned on or off (--no-xxx) */
    on: boolean
    start: number
    end: number
}

interface Option {
    name: string
    kind: OptionKind
    /** State the short option sets */
    shortOn: boolean
}

const LONG = new Map<string, Option>()
const SHORT = new Map<string, Option>()
for (const [name, kind, short, negated] of CURL_OPTIONS) {
    const option = { name, kind, shortOn: !negated }
    LONG.set(name, option)
    if (short) SHORT.set(short, option)
}

/** The argument as written in the command, so that messages never contain values from env */
export function excerpt(command: string, { start, end }: { start: number; end: number }): string {
    return end - start > 80 ? `${command.slice(start, start + 80)}…` : command.slice(start, end)
}

/** Parse argv (without curl itself) the way parse_args / getparameter do in curl */
export function parseArgs(command: string, tokens: Token[], inlineValue: boolean): Arg[] {
    const args: Arg[] = []
    let flagsEnded = false

    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i]!
        const { value: text, start } = token
        const fail = (message: string) => new CurlParseError(message, start, token.end)
        const nextValue = (option: string): { value: string; end: number } => {
            const next = tokens[++i]
            if (!next) throw fail(`Option ${option} requires a value`)
            return next
        }

        if (flagsEnded || !text.startsWith('-')) {
            args.push({ name: 'url', value: text, on: true, start, end: token.end })
        } else if (text === '--') {
            flagsEnded = true
        } else if (text.startsWith('--')) {
            const [, prefix, name = '', inline] = /^--(no-|expand-)?([^=]*)(?:=([\s\S]*))?$/.exec(text)!
            if (inline !== undefined && !inlineValue) {
                throw fail(`--name=value requires curl 8.16.0 or later: ${excerpt(command, token)}`)
            }
            const option = LONG.get(name)
            if (!option) throw fail(`Unknown curl option ${excerpt(command, token)}`)
            if (prefix === 'expand-') throw fail('--expand-* is not supported')
            if (prefix === 'no-' && option.kind !== 'bool') {
                throw fail(`Option --${name} does not support the --no- prefix`)
            }
            const { value, end } =
                option.kind !== 'value'
                    ? { value: '', end: token.end }
                    : inline !== undefined
                      ? { value: inline, end: token.end }
                      : nextValue(text)
            args.push({ name, value, on: prefix !== 'no-', start, end })
        } else {
            // Short options can be combined; the rest after one that takes a value is its value: -sSXPOST
            let j = 1
            do {
                const option = SHORT.get(text[j] ?? '')
                if (!option) throw fail(`Unknown curl option -${text[j] ?? ''}`)
                j++
                if (option.kind === 'value') {
                    const { value, end } =
                        j < text.length
                            ? { value: text.slice(j), end: token.end }
                            : nextValue(`-${text[j - 1]}`)
                    args.push({ name: option.name, value, on: true, start, end })
                    break
                }
                args.push({ name: option.name, value: '', on: option.shortOn, start, end: token.end })
            } while (j < text.length)
        }
    }
    return args
}

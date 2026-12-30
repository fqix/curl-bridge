import type { FormPart } from './types.ts'

const TYPE_BY_EXTENSION: [string, string][] = [
    ['.gif', 'image/gif'],
    ['.jpg', 'image/jpeg'],
    ['.jpeg', 'image/jpeg'],
    ['.png', 'image/png'],
    ['.svg', 'image/svg+xml'],
    ['.txt', 'text/plain'],
    ['.htm', 'text/html'],
    ['.html', 'text/html'],
    ['.pdf', 'application/pdf'],
    ['.xml', 'application/xml']
]

/** Same as Curl_mime_contenttype in libcurl */
function guessContentType(filename: string): string | undefined {
    const lower = filename.toLowerCase()
    return TYPE_BY_EXTENSION.find(([ext]) => lower.endsWith(ext))?.[1]
}

export interface FormContext {
    readFile(path: string): Uint8Array
    decode(bytes: Uint8Array): string | Uint8Array
    warn(message: string): void
    fail(message: string): Error
}

/** Parse the value of -F / --form-string the way formparse does in curl */
export function parseFormField(input: string, literal: boolean, ctx: FormContext): FormPart {
    const eq = input.indexOf('=')
    if (eq < 0) throw ctx.fail(`Malformed form field ${input}, expected name=content`)
    const name = input.slice(0, eq)
    const spec = input.slice(eq + 1)
    if (literal) return { name, data: spec }
    if (spec.startsWith('(') || (name === '' && spec === ')')) {
        throw ctx.fail('Nested multipart in --form is not supported')
    }

    const source = spec[0] === '@' || spec[0] === '<' ? spec[0] : ''
    const { content, params } = splitParams(spec.slice(source.length), source === '@' ? ',' : '')
    if (params === undefined) throw ctx.fail('Several files in one --form field are not supported')

    const part: FormPart = { name, data: source ? ctx.decode(ctx.readFile(content)) : content }
    // Unknown segments right after type belong to the Content-Type itself, e.g. ;charset=utf-8
    let inType = false
    for (const { text, gap, quoted } of params) {
        const [, key = '', value = ''] = /^(type|filename|headers|encoder)=([\s\S]*)$/i.exec(text) ?? []
        const name = key.toLowerCase()
        if (inType && (name === '' || name === 'type')) {
            part.contentType += `;${gap}${text.trimEnd()}`
            continue
        }
        inType = name === 'type'
        if (name === 'type') part.contentType = value.trim()
        else if (name === 'filename') part.filename = quoted ?? value.trim()
        else if (text) ctx.warn(`Form field parameter ${text} is ignored`)
    }
    if (source === '@') {
        part.filename ??= content.split('/').pop()!
        part.contentType ??=
            guessContentType(part.filename) ?? guessContentType(content) ?? 'application/octet-stream'
    } else if (part.filename !== undefined && !part.contentType) {
        const guessed = guessContentType(part.filename)
        if (guessed) part.contentType = guessed
    }
    return part
}

interface Param {
    text: string
    /** Blanks after the semicolon, kept when the segment is part of the Content-Type */
    gap: string
    /** Value of key="..." without quotes and escapes */
    quoted?: string
}

/** Split content;key=value;key="value". params is undefined when separator (the comma between files) is found */
function splitParams(spec: string, separator: string): { content: string; params?: Param[] } {
    let i = 0
    const readWord = (allowKey: boolean): { raw: string; quoted?: string; gap: string } => {
        const gapStart = i
        while (/[ \t]/.test(spec[i] ?? '')) i++
        const from = i
        const key = (allowKey && /^\w+=(?=")/.exec(spec.slice(i))?.[0]) || ''
        const open = i + key.length
        const close = closingQuote(spec, open)
        if (close > 0) i = close + 1
        while (i < spec.length && spec[i] !== ';' && spec[i] !== separator) i++
        const word = { raw: spec.slice(from, i), gap: spec.slice(gapStart, from) }
        if (close < 0) return word
        return { ...word, quoted: spec.slice(open + 1, close).replace(/\\([\\"])/g, '$1') }
    }

    const first = readWord(false)
    const content = first.quoted ?? first.raw.replace(/[ \t]+$/, '')
    const params: Param[] = []
    while (spec[i] === ';') {
        i++
        const { raw, quoted, gap } = readWord(true)
        params.push({ text: raw, gap, ...(quoted !== undefined && { quoted }) })
    }
    return i < spec.length ? { content } : { content, params }
}

/** Index of the quote that closes the one at open, or -1 when there is no quoted string there */
function closingQuote(text: string, open: number): number {
    if (text[open] !== '"') return -1
    for (let i = open + 1; i < text.length; i++) {
        if (text[i] === '\\') i++
        else if (text[i] === '"') return i
    }
    return -1
}

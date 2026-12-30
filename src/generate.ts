import { toBytes } from './encoding.ts'
import type { CurlSettings, FormPart, HttpRequestIR } from './types.ts'

export interface ToCurlOptions {
    /**
     * Saves content that does not fit a command line and returns a path curl can read.
     * Used for binary content, which throws without it, and for text over 100 KB, which is inlined without it.
     */
    writeFile?: (data: Uint8Array, suggestedName: string) => string
    /**
     * Hide the values of Authorization, Cookie and Proxy-Authorization, and credentials in the URL
     * and proxy. Pass an object to hide more; the body is never changed.
     */
    redact?: boolean | RedactOptions
    /** Put each option on its own line */
    multiline?: boolean
    /** Settings a request cannot carry, such as insecure (-k) or proxy (-x) */
    settings?: CurlSettings
}

export interface RedactOptions {
    /** More header names, case-insensitive, such as X-Api-Key */
    headers?: readonly string[]
    /** Names of parameters in the URL and the Referer, case-insensitive, such as token */
    params?: readonly string[]
}

const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
/** Linux limits a single argument to 128 KB */
const MAX_INLINE_BYTES = 100_000
const SENSITIVE_HEADERS = ['authorization', 'cookie', 'proxy-authorization']

/** Generate a curl command that can be pasted into bash / zsh */
export function toCurl(ir: HttpRequestIR, options: ToCurlOptions = {}): string {
    const url = new URL(ir.url)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new TypeError(`Unsupported protocol ${url.protocol}`)
    }
    const redact = options.redact === true ? {} : options.redact || undefined
    const secretHeaders = new Set(
        redact && [...SENSITIVE_HEADERS, ...(redact.headers ?? []).map((name) => name.toLowerCase())]
    )
    if (redact && (url.username || url.password)) {
        url.username = '***'
        url.password = ''
    }
    const secretParams = new Set(redact?.params?.map((name) => name.toLowerCase()))
    const href = redactParams(url.href, secretParams)
    if (!TOKEN.test(ir.method)) throw new TypeError(`Invalid method ${ir.method}`)

    /** One entry per option, together with its value */
    const args: string[] = []
    // Without -g, curl expands [] and {} in the URL
    if (/[[\]{}]/.test(href)) args.push('-g')
    args.push(quote(href))

    // Omit -X when curl picks the same method: -X also forces it on redirected requests
    if (ir.method === 'HEAD' && !ir.body) args.push('-I')
    else if (ir.method !== (ir.body ? 'POST' : 'GET')) args.push(`-X ${quote(ir.method)}`)

    let hasContentType = false
    for (const [name, value] of ir.headers) {
        if (!TOKEN.test(name) || /[\r\n\0]/.test(value)) {
            throw new TypeError(`Invalid header ${JSON.stringify(name)}`)
        }
        const lower = name.toLowerCase()
        // curl computes the length, and the multipart Content-Type needs the boundary curl generates
        if (lower === 'content-length') continue
        if (lower === 'content-type') {
            if (ir.body?.type === 'multipart') continue
            hasContentType = true
        }
        let shown = secretHeaders.has(lower) ? '***' : value.trim()
        // The previous page often has the same parameters
        if (lower === 'referer') shown = redactParams(shown, secretParams)
        args.push(`-H ${quote(shown ? `${name}: ${shown}` : `${name};`)}`)
    }

    const save = (data: Uint8Array, suggestedName: string): string => {
        if (!options.writeFile) {
            throw new TypeError(
                'Binary body cannot be written in a command line, pass options.writeFile to save it'
            )
        }
        return options.writeFile(data, suggestedName)
    }
    const isInline = (data: string | Uint8Array): data is string =>
        isText(data) && (!options.writeFile || toBytes(data).length <= MAX_INLINE_BYTES)
    if (ir.body?.type === 'raw') {
        // curl adds application/x-www-form-urlencoded by default
        if (!hasContentType) args.push(`-H ${quote('Content-Type:')}`)
        const { data } = ir.body
        if (isInline(data)) args.push(`--data-raw ${quote(data)}`)
        else args.push(`--data-binary ${quote(`@${save(toBytes(data), 'body.bin')}`)}`)
    } else if (ir.body) {
        for (const part of ir.body.parts) args.push(formArg(part, isInline, save))
    }

    const { followRedirects, insecure, proxy, timeoutMs, compressed } = {
        ...ir.settings,
        ...options.settings
    }
    if (followRedirects) args.push('-L')
    if (insecure) args.push('-k')
    if (compressed) args.push('--compressed')
    if (proxy) {
        const shown = redact ? proxy.replace(/^([a-z0-9]+:\/\/)?.*@/i, '$1***@') : proxy
        args.push(`-x ${quote(shown)}`)
    }
    if (timeoutMs) args.push(`-m ${timeoutMs / 1000}`)
    return `curl ${args.join(options.multiline ? ' \\\n  ' : ' ')}`
}

/** Hide the values of the named parameters of a URL without touching how the others are written */
function redactParams(url: string, names: Set<string>): string {
    // The fragment too, since some logins return tokens there
    return url.replace(/([?&#])([^?&#=]*)=[^&#]*/g, (pair, separator: string, name: string) => {
        const [decoded = ''] = new URLSearchParams(name).keys()
        return names.has(decoded.toLowerCase()) ? `${separator}${name}=***` : pair
    })
}

function formArg(
    part: FormPart,
    isInline: (data: string | Uint8Array) => data is string,
    save: (data: Uint8Array, suggestedName: string) => string
): string {
    const { name, data, filename, contentType } = part
    if (/[=\0]/.test(name)) {
        throw new TypeError(`Form field name ${JSON.stringify(name)} cannot be used with curl`)
    }
    if (isInline(data) && filename === undefined && !contentType) {
        return `--form-string ${quote(`${name}=${data}`)}`
    }

    const content = isInline(data)
        ? formQuote(data)
        : (filename === undefined ? '<' : '@') +
          formQuote(save(toBytes(data), filename?.split(/[\\/]/).pop() || 'part.bin'))
    let spec = `${name}=${content}`
    if (filename !== undefined) spec += `;filename=${formQuote(filename)}`
    if (contentType) {
        // headers=@file makes curl read a local file, so it must not get in through the Content-Type
        if (
            !/^[^\s;,/]+\/[^\s;,]+([ \t]*;[ \t]*[^\s;,]+)*$/.test(contentType) ||
            /;\s*(headers|filename|encoder)=/i.test(contentType)
        ) {
            throw new TypeError(`Invalid form field Content-Type ${JSON.stringify(contentType)}`)
        }
        spec += `;type=${contentType}`
    }
    return `-F ${quote(spec)}`
}

/** A command line argument cannot contain NUL */
function isText(data: string | Uint8Array): data is string {
    return typeof data === 'string' && !data.includes('\0')
}

/** Quote inside a -F value, so that ; , @ < in the content are not taken as syntax */
function formQuote(text: string): string {
    if (text.includes('\0')) throw new TypeError('Form field cannot contain NUL')
    return `"${text.replace(/[\\"]/g, '\\$&')}"`
}

function quote(text: string): string {
    return /^\w+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`
}

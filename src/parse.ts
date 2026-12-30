import { excerpt, parseArgs, type Arg } from './args.ts'
import { concatBytes, textOrBytes, toBytes, urlEncode, utf8ToByteString } from './encoding.ts'
import { parseFormField } from './form.ts'
import { tokenize, type Token } from './tokenize.ts'
import {
    CurlParseError,
    type FormPart,
    type HttpRequestIR,
    type CurlSettings,
    type CurlWarning
} from './types.ts'
import { convertEscapes, curlBehavior, type CurlBehavior } from './version.ts'

export interface FromCurlOptions {
    /**
     * Reads files referenced by -d @file, -F name=@file and so on.
     * Not set by default: file references throw, so parsing an untrusted string never reads local files.
     */
    readFile?: (path: string) => string | Uint8Array
    /**
     * Interpret the command as this curl version does, e.g. '8.14.1' (see curl --version).
     * Defaults to the latest. macOS and Linux distributions differ because they ship different versions.
     */
    curlVersion?: string
    /**
     * Values for $NAME and ${NAME}; variables that are not listed are kept as is with a warning.
     * Pass only what the command needs: with all of process.env, an untrusted command could
     * put any of your secrets in the request.
     */
    env?: Readonly<Record<string, string | undefined>>
}

export interface ParseResult {
    ir: HttpRequestIR
    warnings: CurlWarning[]
}

/** Only affect what curl prints or saves, not the request, so they are silently ignored */
const OUTPUT_ONLY = new Set(
    `basic buffer clobber create-dirs disable dump-header fail fail-early fail-with-body include
    out-null output output-dir parallel progress-bar progress-meter remote-header-name remote-name
    remote-name-all remote-time remove-on-error show-error show-headers silent skip-existing stderr
    styled-output trace trace-ascii trace-config trace-ids trace-time verbose write-out`.split(/\s+/)
)

/** Only affect how the connection is made or retried; the request content stays the same */
const CONNECTION_ONLY = new Set(
    `connect-timeout expect100-timeout happy-eyeballs-timeout-ms http1.0 http1.1 http2
    http2-prior-knowledge http3 http3-only ipv4 ipv6 keepalive keepalive-cnt keepalive-time limit-rate
    max-filesize retry retry-all-errors retry-connrefused retry-delay retry-max-time speed-limit
    speed-time tcp-fastopen tcp-nodelay`.split(/\s+/)
)

/** Change the request itself, so ignoring them would give a wrong result */
const UNSUPPORTED = new Set(['config', 'next', 'upload-file'])

/** Need a challenge from the server and cannot be replaced by a Basic header */
const CHALLENGE_AUTH = new Set(['anyauth', 'digest', 'negotiate', 'ntlm', 'ntlm-wb'])

/** Parse one curl command in bash syntax */
export function parseCurl(command: string, options: FromCurlOptions = {}): ParseResult {
    const behavior = curlBehavior(options.curlVersion)
    const { tokens, warnings, ...input } = tokenize(command, options.env)
    let { stdin } = input
    const fail = (message: string, at: { start: number; end: number }) =>
        new CurlParseError(message, at.start, at.end)
    const warn = (message: string, at: { start: number; end: number }) =>
        void warnings.push({ message, start: at.start, end: at.end })
    const program = findProgram(tokens, warn, command.length)
    const args = parseArgs(command, tokens.slice(program + 1), behavior.inlineValue)
    const readFile = (path: string, arg: Arg): Uint8Array => {
        if (path === '-' && stdin !== undefined) {
            const content = toBytes(stdin)
            stdin = '' // it can only be read once
            return content
        }
        if (!options.readFile) {
            throw fail(`Reading a file is not allowed, pass options.readFile: ${excerpt(command, arg)}`, arg)
        }
        return toBytes(options.readFile(path))
    }

    let urlArg: Arg | undefined
    let customMethod: string | undefined
    let head = false
    let get = false
    let globoff = false
    let json = false
    let user: { value: string; arg: Arg } | undefined
    let challengeAuth: Arg | undefined
    let bearer = ''
    let range = ''
    let urlQueryArg: Arg | undefined
    const urlQuery: string[] = []
    let userAgent = ''
    let referer = ''
    const cookies: string[] = []
    const headers: [string, string][] = []
    /** Headers set or removed with -H, which take precedence over -u, -b and so on */
    const explicit = new Set<string>()
    const chunks: Uint8Array[] = []
    let dataArg: Arg | undefined
    const parts: FormPart[] = []
    let formArg: Arg | undefined
    const settings: CurlSettings = {}

    const addHeaderLine = (line: string, arg: Arg) => {
        const colon = line.indexOf(':')
        if (colon > 0) {
            const name = line.slice(0, colon).trim()
            const value = line.slice(colon + 1).trim()
            explicit.add(name.toLowerCase())
            if (value) {
                headers.push([name, value])
            } else if (/^(accept|user-agent|host)$/i.test(name)) {
                warn(`Removing the default ${name} header cannot be represented`, arg)
            }
            return
        }
        // "Name;" sends an empty value
        const empty = /^([^;]+);\s*$/.exec(line)
        if (colon < 0 && empty) {
            const name = empty[1]!.trim()
            explicit.add(name.toLowerCase())
            headers.push([name, ''])
        } else {
            warn(`Ignored malformed header: ${excerpt(command, arg)}`, arg)
        }
    }

    for (const arg of args) {
        const { name, value, on } = arg
        switch (name) {
            case 'url':
                if (urlArg) throw fail('Only one URL per command is supported', arg)
                urlArg = arg
                break
            case 'request':
                customMethod = value
                break
            case 'head':
                head = on
                break
            case 'get':
                get = on
                break
            case 'globoff':
                globoff = on
                break
            case 'header':
                if (value.startsWith('@')) {
                    const text = new TextDecoder().decode(readFile(value.slice(1), arg))
                    for (const line of text.split(/\r?\n/)) if (line) addHeaderLine(line, arg)
                } else {
                    addHeaderLine(value, arg)
                }
                break
            case 'user':
                user = { value, arg }
                break
            case 'oauth2-bearer':
                bearer = value
                break
            case 'range':
                // curl completes a single number to an open range
                range = /^\d+$/.test(value) ? `${value}-` : value
                break
            case 'url-query':
                urlQuery.push(
                    value.startsWith('+') ? value.slice(1) : urlEncodeField(value, arg, readFile)
                )
                urlQueryArg = arg
                break
            case 'user-agent':
                userAgent = value
                break
            case 'referer':
                referer = value.replace(/;auto$/, '')
                break
            case 'cookie':
                if (value.includes('=')) cookies.push(value.trimStart())
                else warn('Reading cookies from a file is not supported', arg)
                break
            case 'json':
            case 'data':
            case 'data-ascii':
            case 'data-binary':
            case 'data-raw':
            case 'data-urlencode':
                // Several -d are joined with &, --json is appended as is
                if (dataArg && name !== 'json') chunks.push(toBytes('&'))
                if (name === 'json') json = true
                chunks.push(readData(arg, readFile))
                dataArg = arg
                break
            case 'form':
            case 'form-string':
                parts.push(
                    parseFormField(value, name === 'form-string', {
                        readFile: (path) => readFile(path, arg),
                        decode: textOrBytes,
                        warn: (message) => warn(`${message}: ${excerpt(command, arg)}`, arg),
                        fail: (message) => fail(`${message}: ${excerpt(command, arg)}`, arg)
                    })
                )
                formArg = arg
                break
            case 'location':
                settings.followRedirects = on
                break
            case 'location-trusted':
                settings.followRedirects = on
                if (on) warn('--location-trusted is treated as --location: credentials stay on the host', arg)
                break
            case 'insecure':
                settings.insecure = on
                break
            case 'compressed':
                settings.compressed = on
                break
            case 'proxy':
                settings.proxy = value
                break
            case 'max-time': {
                if (!/^\d+(\.\d*)?$/.test(value)) throw fail(`Invalid --max-time: ${excerpt(command, arg)}`, arg)
                settings.timeoutMs = Math.round(Number(value) * 1000)
                break
            }
            default:
                if (UNSUPPORTED.has(name)) throw fail(`Option --${name} is not supported`, arg)
                if (CHALLENGE_AUTH.has(name) && on) challengeAuth = arg
                if (!OUTPUT_ONLY.has(name) && !CONNECTION_ONLY.has(name)) warn(`Option --${name} is ignored`, arg)
        }
    }

    if (!urlArg) throw fail('No URL specified', { start: 0, end: command.length })
    if (formArg && (dataArg || head)) {
        throw fail('--form cannot be combined with --data or --head', formArg)
    }
    if (dataArg && head && !get) throw fail('--head cannot be combined with --data', dataArg)

    const data = dataArg && textOrBytes(concatBytes(chunks))
    let query = get ? data : undefined
    if (query instanceof Uint8Array) throw fail('Binary data cannot be used with --get', dataArg!)
    if (urlQueryArg && query === undefined) query = urlQuery.join('&')
    else if (urlQueryArg) warn('curl ignores --url-query when --get has data', urlQueryArg)
    query &&= convertEscapes(query, behavior.queryEscapeCase)
    const { url, userInfo } = resolveUrl(command, urlArg, globoff, query, behavior, warn)

    const addDefault = (name: string, value: string) => {
        if (value && !explicit.has(name.toLowerCase())) headers.push([name, value])
    }
    const credentials = user?.value ?? userInfo
    if (bearer) {
        addDefault('Authorization', `Bearer ${bearer}`)
    } else if (credentials && challengeAuth) {
        warn(`Credentials are dropped, --${challengeAuth.name} is not supported`, challengeAuth)
    } else if (credentials) {
        if (user && !user.value.includes(':')) {
            warn('curl would prompt for the password, an empty one is used', user.arg)
        }
        const pair = credentials.includes(':') ? credentials : `${credentials}:`
        addDefault('Authorization', `Basic ${btoa(utf8ToByteString(pair))}`)
    }
    addDefault('User-Agent', userAgent)
    addDefault('Referer', referer)
    addDefault('Cookie', cookies.join(behavior.cookieSeparator))
    if (json) {
        addDefault('Content-Type', 'application/json')
        addDefault('Accept', 'application/json')
    }

    const ir: HttpRequestIR = {
        method: customMethod ?? (head ? 'HEAD' : formArg || (dataArg && !get) ? 'POST' : 'GET'),
        url,
        headers,
        settings
    }
    if (formArg) {
        // The Content-Type needs a boundary, which the sender generates
        const custom = headers.find(([name]) => name.toLowerCase() === 'content-type')?.[1]
        if (custom && !/^multipart\/form-data\b/i.test(custom)) {
            warn('The given Content-Type is replaced by multipart/form-data', formArg)
        }
        ir.headers = headers.filter(([name]) => name.toLowerCase() !== 'content-type')
        ir.body = { type: 'multipart', parts }
    } else if (data !== undefined && !get) {
        if (!json) addDefault('Content-Type', 'application/x-www-form-urlencoded')
        // With a body, curl describes the range of the upload instead
        if (range) addDefault('Content-Range', `bytes ${range}/${toBytes(data).length}`)
        ir.body = { type: 'raw', data }
    } else if (range) {
        addDefault('Range', `bytes=${range}`)
    }
    return { ir, warnings }
}

/** Skip what documentation puts before curl: a prompt, variable assignments and sudo */
function findProgram(
    tokens: Token[],
    warn: (message: string, at: Token) => void,
    commandLength: number
): number {
    let i = /^[$%]$/.test(tokens[0]?.value ?? '') ? 1 : 0
    for (; i < tokens.length; i++) {
        const token = tokens[i]!
        const variable = /^([A-Za-z_]\w*)=/.exec(token.value)?.[1]
        if (variable) warn(`Assignment of ${variable} is ignored`, token)
        else if (token.value !== 'sudo') break
    }
    const program = tokens[i]
    if (!program || !/^(?:.*[\\/])?curl(?:\.exe)?$/.test(program.value)) {
        throw new CurlParseError('Not a curl command', program?.start ?? 0, program?.end ?? commandLength)
    }
    return i
}

/** Get the content of one --data* option the way set_data does in curl */
function readData(arg: Arg, readFile: (path: string, arg: Arg) => Uint8Array): Uint8Array {
    const { name, value } = arg
    if (name === 'data-urlencode') return toBytes(urlEncodeField(value, arg, readFile))
    if (!value.startsWith('@') || name === 'data-raw') return toBytes(value)
    const bytes = readFile(value.slice(1), arg)
    // -d @file strips newlines and NUL, --data-binary and --json keep them
    return name === 'data' || name === 'data-ascii'
        ? bytes.filter((b) => b !== 0x0a && b !== 0x0d && b !== 0)
        : bytes
}

/** [name]=content or [name]@file: only the content is encoded. With neither, all of it is content */
function urlEncodeField(
    value: string,
    arg: Arg,
    readFile: (path: string, arg: Arg) => Uint8Array
): string {
    const at = value.includes('=') ? value.indexOf('=') : value.indexOf('@')
    const field = value.slice(0, Math.max(at, 0))
    const content = value.slice(at + 1)
    const bytes = value[at] === '@' ? readFile(content, arg) : toBytes(content)
    return (field && `${field}=`) + urlEncode(bytes)
}

function resolveUrl(
    command: string,
    arg: Arg,
    globoff: boolean,
    query: string | undefined,
    behavior: CurlBehavior,
    warn: (message: string, arg: Arg) => void
): { url: string; userInfo: string } {
    let text = arg.value
    if (!globoff) {
        if (/(?<!\\)(\{[^{}]*\}|\[\w+-\w+(:\d+)?\])/.test(text)) {
            warn('URL globbing ([1-3], {a,b}) is not expanded', arg)
        }
        text = text.replace(/\\([[\]{},])/g, '$1')
    }
    // curl assumes http when there is no scheme
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `http://${text}`

    if (query) {
        const [, base = '', fragment = ''] = /^([^#]*)([\s\S]*)$/.exec(text)!
        const joiner = !base.includes('?') ? '?' : /[?&]$/.test(base) ? '' : '&'
        text = base + joiner + query + fragment
    }

    let url: URL
    let userInfo = ''
    try {
        url = new URL(text)
        if (url.username || url.password) {
            userInfo = `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`
            url.username = ''
            url.password = ''
        }
    } catch {
        throw new CurlParseError(`Invalid URL ${excerpt(command, arg)}`, arg.start, arg.end)
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new CurlParseError(`Unsupported protocol ${url.protocol}`, arg.start, arg.end)
    }
    if (behavior.uppercasePathEscapes) url.pathname = convertEscapes(url.pathname, 'upper')
    return { url: url.href, userInfo }
}

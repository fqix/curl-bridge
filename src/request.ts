import { byteStringToUtf8, utf8ToByteString } from './encoding.ts'
import { serializeMultipart, setBody } from './config.ts'
import type { CurlWarning, HttpRequestIR } from './types.ts'

/** The DOM types only accept views of an ArrayBuffer, not of a SharedArrayBuffer */
type FetchBody = string | Uint8Array<ArrayBuffer>

/**
 * Convert to a standard Request. What it cannot express (proxy, insecure, ...) is reported in warnings.
 * The Request constructor throws a TypeError for GET / HEAD with a body.
 */
export function toRequest(ir: HttpRequestIR): { request: Request; warnings: CurlWarning[] } {
    const warnings: CurlWarning[] = []
    const warn = (message: string) => void warnings.push({ message })

    const headers = new Headers()
    for (const [name, value] of ir.headers) {
        const problem = fetchHeaderProblem(name.toLowerCase(), value, ir.url)
        if (problem) warn(`Header ${name} is dropped: ${problem}`)
        // fetch computes the length from the actual body and fails on a mismatch
        else if (name.toLowerCase() !== 'content-length') headers.append(name, utf8ToByteString(value))
    }

    if (ir.settings.insecure) warn('insecure needs a custom dispatcher or agent')
    if (ir.settings.proxy) warn('proxy needs a custom dispatcher or agent')
    if (ir.settings.timeoutMs) warn('timeoutMs is not applied, pass a signal to fetch()')

    let body: FetchBody | undefined
    if (ir.body?.type === 'raw') {
        body = ir.body.data as FetchBody
    } else if (ir.body) {
        const multipart = serializeMultipart(ir.body.parts)
        body = multipart.body as FetchBody
        headers.set('content-type', multipart.contentType)
    }

    const request = new Request(ir.url, {
        method: ir.method,
        headers,
        redirect: ir.settings.followRedirects ? 'follow' : 'manual',
        ...(body !== undefined && { body })
    })
    // A string body gets text/plain automatically; drop it when the IR has no Content-Type
    if (ir.body?.type === 'raw' && !headers.has('content-type')) {
        request.headers.delete('content-type')
    }
    // Browsers silently ignore headers that scripts may not set, such as Cookie
    for (const name of headers.keys()) {
        if (!request.headers.has(name)) warn(`Header ${name} is dropped: not allowed by this browser`)
    }
    return { request, warnings }
}

/** fetch in Node ignores Host and fails on the other headers listed here */
function fetchHeaderProblem(name: string, value: string, url: string): string | undefined {
    switch (name) {
        case 'host':
            return value === new URL(url).host ? undefined : 'fetch always uses the host of the URL'
        case 'connection':
            return /^(close|keep-alive)$/i.test(value) ? undefined : 'not supported by fetch'
        case 'expect':
        case 'keep-alive':
        case 'transfer-encoding':
        case 'upgrade':
            return 'not supported by fetch'
        default:
            return undefined
    }
}

/** Reads a clone, so the original stays usable. Throws a TypeError if its body was already consumed */
export async function fromRequest(request: Request): Promise<HttpRequestIR> {
    const copy = request.clone()
    const ir: HttpRequestIR = {
        method: copy.method,
        url: copy.url,
        headers: [...copy.headers].map(([name, value]) => [name, byteStringToUtf8(value)]),
        settings: { followRedirects: copy.redirect === 'follow' }
    }
    if (copy.body !== null) {
        const bytes = new Uint8Array(await copy.arrayBuffer())
        // Without Request.body (Firefox), an empty body looks like no body
        if (copy.body || bytes.length > 0) await setBody(ir, bytes)
    }
    return ir
}

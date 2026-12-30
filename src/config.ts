import { byteStringToUtf8, concatBytes, textOrBytes, toBytes, utf8ToByteString } from './encoding.ts'
import type { FormPart, HttpRequestIR } from './types.ts'

/** Plain request config that axios, got, undici and node:http all accept */
export interface RequestConfig {
    method: string
    url: string
    /** Repeated headers become an array */
    headers: Record<string, string | string[]>
    /** Always bytes, so that no client re-encodes them; multipart is already serialized */
    body?: Uint8Array
}

type HeaderValue = string | number | boolean | readonly string[] | null | undefined

export interface RequestConfigInput {
    method?: string | undefined
    /** Absolute URL */
    url: string | URL
    /** A plain object, or anything that iterates over entries such as Headers and AxiosHeaders */
    headers?: Iterable<readonly [string, HeaderValue]> | Record<string, HeaderValue> | undefined
    body?: string | Uint8Array | null | undefined
}

/** Convert to a plain config for clients that do not take a Request */
export function toConfig(ir: HttpRequestIR): RequestConfig {
    const headers: Record<string, string | string[]> = {}
    const names = new Map<string, string>()
    for (const [name, value] of ir.headers) {
        const lower = name.toLowerCase()
        // The client computes the length from the actual body
        if (lower === 'content-length') continue
        const bytes = utf8ToByteString(value)
        const key = names.get(lower)
        if (key === undefined) {
            names.set(lower, name)
            headers[name] = bytes
        } else if (lower === 'cookie') {
            headers[key] += `; ${bytes}`
        } else {
            headers[key] = [headers[key]!, bytes].flat()
        }
    }

    const config: RequestConfig = { method: ir.method, url: ir.url, headers }
    if (ir.body?.type === 'raw') {
        config.body = exactBytes(toBytes(ir.body.data))
    } else if (ir.body) {
        const { body, contentType } = serializeMultipart(ir.body.parts)
        delete headers[names.get('content-type') ?? '']
        headers['Content-Type'] = contentType
        config.body = body
    }
    return config
}

/** Inverse of toConfig */
export async function fromConfig(input: RequestConfigInput): Promise<HttpRequestIR> {
    const { method = 'GET', url, headers = {}, body } = input
    // Clients often type the body as any, so FormData and streams can get here
    if (body !== null && body !== undefined && typeof body !== 'string' && !(body instanceof Uint8Array)) {
        throw new TypeError('body must be a string or Uint8Array')
    }
    const ir: HttpRequestIR = {
        method: method.toUpperCase(),
        url: new URL(url).href,
        headers: [],
        settings: {}
    }
    const entries = Symbol.iterator in headers ? headers : Object.entries(headers)
    for (const [name, value] of entries as Iterable<readonly [string, HeaderValue]>) {
        // axios uses null and false for removed headers; HTTP/2 requests contain pseudo headers like :path
        if (value === null || value === undefined || value === false || name.startsWith(':')) continue
        for (const item of Array.isArray(value) ? value : [value]) {
            ir.headers.push([name, byteStringToUtf8(String(item))])
        }
    }
    if (body !== null && body !== undefined) await setBody(ir, toBytes(body))
    return ir
}

/** Set the body, turning multipart/form-data into parts according to the Content-Type header */
export async function setBody(ir: HttpRequestIR, bytes: Uint8Array): Promise<void> {
    const isContentType = ([name]: [string, string]) => name.toLowerCase() === 'content-type'
    const contentType = ir.headers.find(isContentType)?.[1]
    const parts = contentType ? await parseMultipart(bytes, contentType) : undefined
    if (parts) {
        ir.headers = ir.headers.filter((header) => !isContentType(header))
        ir.body = { type: 'multipart', parts }
    } else {
        ir.body = { type: 'raw', data: textOrBytes(bytes) }
    }
}

/** axios sends the whole ArrayBuffer behind a view, so the view has to cover all of it */
function exactBytes(bytes: Uint8Array): Uint8Array {
    return bytes.byteLength === bytes.buffer.byteLength ? bytes : Uint8Array.from(bytes)
}

/**
 * FormData is not used because it differs from curl: it cannot set the Content-Type of a text field,
 * rewrites \n to \r\n, and adds application/octet-stream to files without a type.
 */
export function serializeMultipart(parts: FormPart[]): { body: Uint8Array; contentType: string } {
    // Not randomUUID, which browsers only offer on secure pages
    const random = crypto.getRandomValues(new Uint8Array(16))
    const boundary = `----curl-bridge-${Array.from(random, (b) => b.toString(16).padStart(2, '0')).join('')}`
    const escape = (text: string) =>
        text.replace(/["\r\n]/g, (c) => ({ '"': '%22', '\r': '%0D', '\n': '%0A' })[c]!)
    const chunks: Uint8Array[] = []
    for (const { name, data, filename, contentType } of parts) {
        if (contentType && /[\r\n]/.test(contentType)) {
            throw new TypeError(`Invalid form field Content-Type ${JSON.stringify(contentType)}`)
        }
        let head = `--${boundary}\r\nContent-Disposition: form-data; name="${escape(name)}"`
        if (filename !== undefined) head += `; filename="${escape(filename)}"`
        if (contentType) head += `\r\nContent-Type: ${contentType}`
        chunks.push(toBytes(`${head}\r\n\r\n`), toBytes(data), toBytes('\r\n'))
    }
    chunks.push(toBytes(`--${boundary}--\r\n`))
    return {
        body: concatBytes(chunks),
        contentType: `multipart/form-data; boundary=${boundary}`
    }
}

/** Returns undefined when it is not valid multipart/form-data, and the caller treats it as a raw body */
async function parseMultipart(
    bytes: Uint8Array,
    contentType: string
): Promise<FormPart[] | undefined> {
    if (!/^multipart\/form-data\b/i.test(contentType)) return undefined
    let form: FormData
    try {
        form = await new Response(bytes as Uint8Array<ArrayBuffer>, {
            headers: { 'content-type': contentType }
        }).formData()
    } catch {
        return undefined
    }
    const parts: FormPart[] = []
    for (const [name, value] of form) {
        if (typeof value === 'string') {
            parts.push({ name, data: value })
            continue
        }
        const part: FormPart = {
            name,
            data: textOrBytes(new Uint8Array(await value.arrayBuffer())),
            filename: value.name
        }
        if (value.type) part.contentType = value.type
        parts.push(part)
    }
    return parts
}

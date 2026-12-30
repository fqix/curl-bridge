/** Intermediate representation between curl and request objects */
export interface HttpRequestIR {
    method: string
    /** Absolute URL without credentials (parsing turns them into Authorization) */
    url: string
    /** An array keeps order and duplicates; the multipart Content-Type is never listed here */
    headers: [name: string, value: string][]
    body?: HttpBody
    settings: CurlSettings
}

export type HttpBody =
    { type: 'raw'; data: string | Uint8Array } | { type: 'multipart'; parts: FormPart[] }

export interface FormPart {
    name: string
    data: string | Uint8Array
    /** A part with a filename is a file field */
    filename?: string
    contentType?: string
}

/** Settings of a curl command that affect the transfer but are not part of the HTTP message */
export interface CurlSettings {
    followRedirects?: boolean
    insecure?: boolean
    proxy?: string
    timeoutMs?: number
    compressed?: boolean
}

export interface CurlWarning {
    message: string
    /** Position in the curl string, only set when parsing curl */
    start?: number
    end?: number
}

export class CurlParseError extends SyntaxError {
    override name = 'CurlParseError'
    readonly start: number
    readonly end: number

    constructor(message: string, start: number, end: number) {
        super(message)
        this.start = start
        this.end = end
    }
}

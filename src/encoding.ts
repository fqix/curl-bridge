const encoder = new TextEncoder()
const strictDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function toBytes(data: string | Uint8Array): Uint8Array {
    return typeof data === 'string' ? encoder.encode(data) : data
}

/** Decode valid UTF-8 to a string, keep the bytes otherwise */
export function textOrBytes(bytes: Uint8Array): string | Uint8Array {
    try {
        return strictDecoder.decode(bytes)
    } catch {
        return bytes
    }
}

export function concatBytes(chunks: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
    let offset = 0
    for (const chunk of chunks) {
        out.set(chunk, offset)
        offset += chunk.length
    }
    return out
}

/** One character per UTF-8 byte, for latin1-only APIs such as btoa and Headers */
export function utf8ToByteString(text: string): string {
    let out = ''
    for (const byte of encoder.encode(text)) out += String.fromCharCode(byte)
    return out
}

/** Inverse of utf8ToByteString; returns the input when it is not UTF-8 or not a byte string */
export function byteStringToUtf8(text: string): string {
    if (/[^\0-\xff]/.test(text)) return text
    const decoded = textOrBytes(Uint8Array.from(text, (c) => c.charCodeAt(0)))
    return typeof decoded === 'string' ? decoded : text
}

/** Same as --data-urlencode in curl: keeps unreserved characters only, space becomes + */
export function urlEncode(bytes: Uint8Array): string {
    let out = ''
    for (const byte of bytes) {
        const char = String.fromCharCode(byte)
        if (/[A-Za-z0-9\-._~]/.test(char)) out += char
        else if (char === ' ') out += '+'
        else out += '%' + byte.toString(16).toUpperCase().padStart(2, '0')
    }
    return out
}

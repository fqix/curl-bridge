/** Behavior that depends on the curl version; boundaries were measured with the official images */
export interface CurlBehavior {
    /** --name=value is accepted since 8.16.0 */
    inlineValue: boolean
    /** Separator between several -b: "; " since 8.18.0, ";" before */
    cookieSeparator: string
    /** %xx in data appended to the URL by -G: uppercased since 8.21.0, lowercased before */
    queryEscapeCase: 'upper' | 'lower'
    /** %xx in the URL path is uppercased since 8.20.0 */
    uppercasePathEscapes: boolean
}

export function convertEscapes(text: string, to: 'upper' | 'lower'): string {
    return text.replace(/%[0-9a-f]{2}/gi, (code) =>
        to === 'upper' ? code.toUpperCase() : code.toLowerCase()
    )
}

/** version looks like 8.14.1; the latest behavior is used when omitted */
export function curlBehavior(version?: string): CurlBehavior {
    let current = Infinity
    if (version !== undefined) {
        const match = /^(\d+)\.(\d+)(?:\.\d+)?$/.exec(version)
        if (!match) throw new TypeError(`Invalid curlVersion ${version}, expected e.g. 8.14.1`)
        current = Number(match[1]) * 1000 + Number(match[2])
    }
    return {
        inlineValue: current >= 8016,
        cookieSeparator: current >= 8018 ? '; ' : ';',
        queryEscapeCase: current >= 8021 ? 'upper' : 'lower',
        uppercasePathEscapes: current >= 8020
    }
}

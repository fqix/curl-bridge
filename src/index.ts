import { toCurl, type GenerateOptions } from './generate.ts'
import {
    fromHttpOptions,
    toHttpOptions,
    type HttpOptions,
    type HttpOptionsInput
} from './http.ts'
import { parseCurl, type ParseOptions } from './parse.ts'
import { fromRequest, toRequest } from './request.ts'
import { CurlParseError, type TransferOptions, type Warning } from './types.ts'

export { CurlParseError }
export type {
    GenerateOptions,
    HttpOptions,
    HttpOptionsInput,
    ParseOptions,
    TransferOptions,
    Warning
}

export interface CurlToRequestResult {
    request: Request
    /** Settings of the command that are not part of the HTTP message */
    transfer: TransferOptions
    warnings: Warning[]
}

export interface CurlToHttpOptionsResult {
    options: HttpOptions
    /** Settings of the command that are not part of the HTTP message; every client names them differently */
    transfer: TransferOptions
    warnings: Warning[]
}

/** curl command to a standard Request, for fetch and clients based on it */
export function curlToRequest(command: string, options?: ParseOptions): CurlToRequestResult {
    const { ir, warnings } = parseCurl(command, options)
    const result = toRequest(ir)
    return {
        request: result.request,
        transfer: ir.options,
        warnings: [...warnings, ...result.warnings]
    }
}

/** Request to curl command. The Request stays usable; a TypeError is thrown if its body was consumed */
export async function requestToCurl(request: Request, options?: GenerateOptions): Promise<string> {
    return toCurl(await fromRequest(request), options)
}

/** curl command to plain options, for clients such as axios, got, undici and node:http */
export function curlToHttpOptions(command: string, options?: ParseOptions): CurlToHttpOptionsResult {
    const { ir, warnings } = parseCurl(command, options)
    return { options: toHttpOptions(ir), transfer: ir.options, warnings }
}

/** Plain options to curl command, e.g. to log what a client sends or a server receives */
export async function httpOptionsToCurl(
    input: HttpOptionsInput,
    options?: GenerateOptions
): Promise<string> {
    return toCurl(await fromHttpOptions(input), options)
}

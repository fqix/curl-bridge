import { fromConfig, toConfig, type RequestConfig, type RequestConfigInput } from './config.ts'
import { toCurl, type RedactOptions, type ToCurlOptions } from './generate.ts'
import { parseCurl, type FromCurlOptions } from './parse.ts'
import { fromRequest, toRequest } from './request.ts'
import { CurlParseError, type CurlSettings, type CurlWarning } from './types.ts'

export { CurlParseError }
export type {
    CurlSettings,
    CurlWarning,
    FromCurlOptions,
    RedactOptions,
    RequestConfig,
    RequestConfigInput,
    ToCurlOptions
}

export interface CurlToRequestResult {
    request: Request
    /** Settings of the command that are not part of the HTTP message */
    settings: CurlSettings
    warnings: CurlWarning[]
}

export interface CurlToConfigResult {
    config: RequestConfig
    /** Settings of the command that are not part of the HTTP message; every client names them differently */
    settings: CurlSettings
    warnings: CurlWarning[]
}

/** curl command to a standard Request, for fetch and clients based on it */
export function curlToRequest(command: string, options?: FromCurlOptions): CurlToRequestResult {
    const { ir, warnings } = parseCurl(command, options)
    const result = toRequest(ir)
    return {
        request: result.request,
        settings: ir.settings,
        warnings: [...warnings, ...result.warnings]
    }
}

/** Request to curl command. The Request stays usable; a TypeError is thrown if its body was consumed */
export async function requestToCurl(request: Request, options?: ToCurlOptions): Promise<string> {
    return toCurl(await fromRequest(request), options)
}

/** curl command to a plain config, for clients such as axios, got, undici and node:http */
export function curlToConfig(command: string, options?: FromCurlOptions): CurlToConfigResult {
    const { ir, warnings } = parseCurl(command, options)
    return { config: toConfig(ir), settings: ir.settings, warnings }
}

/** Plain config to curl command, e.g. to log what a client sends or a server receives */
export async function configToCurl(
    input: RequestConfigInput,
    options?: ToCurlOptions
): Promise<string> {
    return toCurl(await fromConfig(input), options)
}

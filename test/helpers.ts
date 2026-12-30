import { execFile } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { promisify } from 'node:util'
import type { RequestConfig } from '../src/index.ts'

const exec = promisify(execFile)

/** Not affected by ~/.curlrc or proxy variables */
const env = {
    PATH: process.env.PATH,
    HOME: '/nonexistent',
    NO_PROXY: '*',
    // Each system may lack the locale of the other
    LC_ALL: process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8'
}

export async function bash(script: string, cwd?: string): Promise<string> {
    const { stdout } = await exec('bash', ['-c', script], { env, cwd, timeout: 20_000 })
    return stdout
}

export interface Received {
    method: string
    path: string
    headers: [string, string][]
    body: Buffer
}

/** Echoes the request as JSON, with the body in base64 */
export async function startEchoServer(): Promise<{ origin: string; close(): void }> {
    const server = createServer((req, res) => {
        const chunks: Buffer[] = []
        req.on('data', (chunk) => chunks.push(chunk))
        req.on('end', () => {
            const headers: [string, string][] = []
            for (let i = 0; i < req.rawHeaders.length; i += 2) {
                const value = Buffer.from(req.rawHeaders[i + 1]!, 'latin1').toString('utf8')
                headers.push([req.rawHeaders[i]!.toLowerCase(), value])
            }
            const body = Buffer.concat(chunks).toString('base64')
            const echo = JSON.stringify({ method: req.method, path: req.url, headers, body })
            // A HEAD response has no body, so the echo goes in a header
            res.setHeader('x-echo', Buffer.from(echo).toString('base64'))
            res.end()
        })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return {
        origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        close: () => server.close()
    }
}

export function decodeEcho(header: string): Received {
    const echo = JSON.parse(Buffer.from(header, 'base64').toString())
    return { ...echo, body: Buffer.from(echo.body, 'base64') }
}

export async function sendWithCurl(command: string, cwd?: string): Promise<Received> {
    // Right after curl, since the command may end with a here-document
    const output = await bash(command.replace(/^curl/, 'curl -sS -i'), cwd)
    const header = /^x-echo: (\S+)/im.exec(output)?.[1]
    if (!header) throw new Error(`No echo from: ${command}\n${output}`)
    return decodeEcho(header)
}

export async function sendWithFetch(request: Request): Promise<Received> {
    const res = await fetch(request)
    return decodeEcho(res.headers.get('x-echo')!)
}

export function sendWithNodeHttp({ url, body, ...options }: RequestConfig): Promise<Received> {
    return new Promise((resolve, reject) => {
        httpRequest(url, options, (res) => {
            res.resume()
            resolve(decodeEcho(res.headers['x-echo'] as string))
        })
            .on('error', reject)
            .end(body)
    })
}

/** Pseudo random numbers with a fixed seed, so failures can be reproduced */
export function createRandom(seed: number): (max: number) => number {
    let state = seed
    return (max) => {
        state = (Math.imul(state, 1103515245) + 12345) >>> 0
        return (state >>> 8) % max
    }
}

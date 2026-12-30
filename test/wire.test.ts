// Send with both the real curl and fetch, then compare what the server received
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { toCurl } from '../src/generate.ts'
import { toConfig } from '../src/config.ts'
import { curlToRequest, requestToCurl } from '../src/index.ts'
import { parseCurl } from '../src/parse.ts'
import { fromRequest } from '../src/request.ts'
import type { FormPart, HttpRequestIR } from '../src/types.ts'
import {
    bash,
    createRandom,
    sendWithCurl,
    sendWithFetch,
    sendWithNodeHttp,
    startEchoServer,
    type Received
} from './helpers.ts'

let server: Awaited<ReturnType<typeof startEchoServer>>
let dir: string
let curlVersion: string
let fileCount = 0

before(async () => {
    curlVersion = /^curl (\d+\.\d+\.\d+)/.exec(await bash('curl --version'))![1]!
    server = await startEchoServer()
    dir = mkdtempSync(join(tmpdir(), 'curl-bridge-'))
    writeFileSync(join(dir, 'text.txt'), 'line1\r\nline 2&=\n')
    writeFileSync(join(dir, 'data.bin'), Buffer.from([0, 255, 10, 13, 128]))
    writeFileSync(join(dir, 'headers'), 'X-One: 1\nX-Two: 2\n')
})
after(() => {
    server.close()
    rmSync(dir, { recursive: true })
})

const readFile = (path: string) => readFileSync(join(dir, path))
const writeFile = (data: Uint8Array) => {
    const path = join(dir, `out-${fileCount++}`)
    writeFileSync(path, data)
    return path
}

/** Headers each client adds on its own, not compared unless set explicitly */
const CLIENT_DEFAULTS = new Set([
    'accept',
    'accept-encoding',
    'accept-language',
    'connection',
    'content-length',
    'sec-fetch-mode',
    'user-agent'
])

function comparable(received: Received, explicit: Set<string>) {
    const type = received.headers.find(([name]) => name === 'content-type')?.[1] ?? ''
    const multipart = type.startsWith('multipart/form-data')
    const headers = received.headers
        .filter(([name]) => explicit.has(name) || !CLIENT_DEFAULTS.has(name))
        .filter(([name]) => !(multipart && name === 'content-type'))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return {
        method: received.method,
        path: received.path,
        headers,
        body: multipart ? splitMultipart(received.body, type) : received.body.toString('latin1')
    }
}

/** Split by boundary, keeping the raw headers of each part */
function splitMultipart(body: Buffer, contentType: string) {
    const boundary = /boundary=(.+)$/.exec(contentType)![1]!
    return body
        .toString('latin1')
        .split(`--${boundary}`)
        .slice(1, -1)
        .map((part) => {
            const [, head = '', data = ''] = /^\r\n([\s\S]*?)\r\n\r\n([\s\S]*)\r\n$/.exec(part)!
            return { head: head.toLowerCase().split('\r\n').sort(), data }
        })
}

const ENCODED_USER_INFO = 'us%40er:p%20w'
const CURL_COMMANDS = [
    `curl URL`,
    `curl URL/a/../b?x=1#frag`,
    `curl 'URL/a?x={1}&y=[2]' -g`,
    `curl URL -X DELETE`,
    `curl URL -I`,
    `curl URL -IGd a=1`,
    `curl URL -d a=1 -d 'b=2 3'`,
    `curl URL -d ''`,
    `curl URL -da=1 -XPUT`,
    `curl URL -d a -H 'Content-Type: text/plain'`,
    `curl URL -d a -H 'Content-Type:'`,
    `curl 'URL/p?x=1' -G -d a=1 --data-urlencode 'b=中 &?'`,
    `curl 'URL/%4b%4B?x=%4b%4B'`,
    `curl 'URL/p?x=%4B' -G -d a=%4B -d b=%4b`,
    `curl 'URL/p#f' -G -d a=1`,
    `curl 'URL/p?x=1&' -G -d a=1`,
    `curl URL --data-urlencode 'a b' --data-urlencode '=a=b' --data-urlencode "n=!*'()~"`,
    `curl URL --json '{"a":1}'`,
    `curl URL --json '[1' --json ',2]' -H 'Accept: text/plain'`,
    `curl URL -d @text.txt`,
    `curl URL --data-ascii @text.txt --data-binary @text.txt`,
    `curl URL --data-binary @data.bin`,
    `curl URL --data-urlencode n@data.bin`,
    `curl URL --data-raw @text.txt`,
    `curl URL -H 'X-A:  1 ' -H 'X-Empty;' -H 'x-b: 中文' -H 'X-Gone:'`,
    `curl URL -H @headers`,
    `curl URL -u 'me:p:w中'`,
    `curl URL -u me:pw -H 'Authorization: Bearer t'`,
    `curl http://${ENCODED_USER_INFO}@HOST/`,
    `curl http://a:b@HOST/ -u c:d`,
    `curl URL -b a=1 -b 'b=2; c=3'`,
    `curl URL -b a=1 -H 'Cookie: z=9'`,
    `curl URL -A 'my agent' -e 'http://ref/;auto'`,
    `curl URL -A a -H 'User-Agent: b'`,
    `curl URL -F a=1 -F 'b=x y;type=text/plain' --form-string 'c=@x;type=y'`,
    `curl URL -F 'f=@text.txt'`,
    `curl URL -F 'f=@text.txt;filename=a.png'`,
    `curl URL -F 'f=@data.bin;type=image/x-y;filename="q\\"\\\\;,.bin"'`,
    `curl URL -F 'f=<text.txt'`,
    `curl URL -F 'f="a;b"' -F 'g= padded  ;filename=n.json'`,
    `curl URL -F 'f=@text.txt;type=text/plain; charset=utf-8;filename=z'`,
    `curl URL -F 'f=x;type=text/plain;filename=z;charset=utf-8'`,
    `curl URL -F 'f=x;type=text/plain;filename="q";type=text/c'`,
    `curl URL -F 'f=x;filename=z;type=text/a;type=text/b'`,
    `curl URL -F a=1 -H 'Content-Type: multipart/form-data'`,
    `curl HOST/no-scheme`,
    `curl URL -d @- <<'EOF'\n{"a": "$HOME",\n "b": 2}\nEOF`,
    `curl URL --json @- <<EOF\n{"a": "\\$x \\\\"}\nEOF\n`,
    `curl URL --data-binary @- <<-EOF -H 'X-After: 1'\n\t\ttabs\n\tEOF`,
    `curl URL --data-binary @- <<< 'here string'`,
    `curl URL -F 'f=<-' <<< text`,
    `curl URL --json @- --json @- <<< once`,
    `curl URL --oauth2-bearer tok`,
    `curl URL --oauth2-bearer tok -u me:pw`,
    `curl URL --oauth2-bearer tok -H 'Authorization: mine'`,
    `curl URL -r 0-99`,
    `curl URL -r 5`,
    `curl URL -r 0-99 -H 'Range: bytes=1-2'`,
    `curl URL -r 0-99 -X PUT`,
    `curl URL -r 0-99 -d abc`,
    `curl URL -r 0-99 -F a=1`,
    `curl 'URL/p?z=1#f' --url-query a=1 -d body`,
    `curl URL --url-query 'a=1 2' --url-query '+b=%2f&c' --url-query 'x y'`,
    `curl URL -G --url-query a=1`,
    `curl URL -G -d q=1 --url-query a=1`,
    `curl URL --http1.1 --connect-timeout 5 --retry 1`
]

test('curl to Request, to RequestConfig and back to curl all send the same as the original command', async (t) => {
    await Promise.all(
        CURL_COMMANDS.map((template) =>
            t.test(template, async () => {
                const command = template
                    .replace('URL', server.origin)
                    .replace('HOST', server.origin.slice('http://'.length))
                const { ir } = parseCurl(command, { readFile, curlVersion })
                const { request } = curlToRequest(command, { readFile, curlVersion })
                const explicit = new Set(ir.headers.map(([name]) => name.toLowerCase()))
                const regenerated = toCurl(ir, { writeFile })
                const [real, viaFetch, viaNodeHttp, viaCurl] = await Promise.all([
                    sendWithCurl(command, dir),
                    sendWithFetch(request),
                    sendWithNodeHttp(toConfig(ir)),
                    sendWithCurl(regenerated)
                ])
                const expected = comparable(real, explicit)
                assert.deepEqual(comparable(viaFetch, explicit), expected)
                assert.deepEqual(comparable(viaNodeHttp, explicit), expected)
                assert.deepEqual(comparable(viaCurl, explicit), expected, regenerated)
            })
        )
    )
})

test('Request to curl sends the same as fetch', async (t) => {
    const form = () => {
        const data = new FormData()
        data.append('text', '@x;type=y "q" \\ \'')
        data.append('text', '<again')
        data.append('file', new Blob(['a"b\\c;,\n'], { type: 'text/css' }), 'we"ird,;.css')
        data.append('bin', new Blob([new Uint8Array([0, 200, 10])]), 'b.bin')
        return data
    }
    const url = () => `${server.origin}/p?a={1}&b=[2]&c='$(id)'`
    const cases: Record<string, () => Request> = {
        get: () => new Request(url()),
        head: () => new Request(url(), { method: 'HEAD' }),
        'custom method': () => new Request(url(), { method: 'PATCH', body: 'x' }),
        'post without body': () => new Request(url(), { method: 'POST' }),
        'empty body': () => new Request(url(), { method: 'POST', body: '' }),
        text: () => new Request(url(), { method: 'POST', body: "@it's $HOME `id` !\n中\\" }),
        urlencoded: () =>
            new Request(url(), { method: 'POST', body: new URLSearchParams({ a: '1 2' }) }),
        binary: () => new Request(url(), { method: 'POST', body: new Uint8Array([0, 1, 255]) }),
        multipart: () => new Request(url(), { method: 'POST', body: form() }),
        headers: () => new Request(url(), { headers: { cookie: 'a=1', 'x-e': '', 'x-q': `'"$x` } })
    }
    await Promise.all(
        Object.entries(cases).map(([name, create]) =>
            t.test(name, async () => {
                const request = create()
                const ir = await fromRequest(request)
                const explicit = new Set(ir.headers.map(([header]) => header.toLowerCase()))
                const command = await requestToCurl(request, { writeFile })
                const [viaCurl, viaFetch] = await Promise.all([
                    sendWithCurl(command),
                    sendWithFetch(request)
                ])
                assert.deepEqual(
                    comparable(viaCurl, explicit),
                    comparable(viaFetch, explicit),
                    command
                )
            })
        )
    )
})

test('random IR: parseCurl(toCurl(ir)) restores it and the real curl sends the same', async () => {
    const random = createRandom(7)
    const pieces = [`'`, '"', '\\', '$(id)', '`', '@', ';', ',', '=', '<', '\n', '\r\n', ' ', '中', '😀', '!', '#', '&', '%41', 'type=', 'a', '-']
    const text = (max: number) =>
        Array.from({ length: random(max + 1) }, () => pieces[random(pieces.length)]).join('')

    const samples = Array.from({ length: 120 }, (): HttpRequestIR => {
        const ir: HttpRequestIR = {
            method: 'POST',
            url: new URL(`/${encodeURIComponent(text(4))}?q=${encodeURIComponent(text(4))}`, server.origin).href,
            headers: [['X-Text', text(6).replace(/[\r\n]/g, '').trim()]],
            settings: {}
        }
        if (random(2)) {
            ir.headers.push(['Content-Type', 'text/plain'])
            ir.body = { type: 'raw', data: text(12) }
        } else {
            const parts = Array.from({ length: 1 + random(3) }, (_, i): FormPart => {
                const part: FormPart = { name: `n${i}`, data: text(8) }
                if (random(2)) {
                    part.filename = `f${text(4).replace(/[\r\n]/g, '')}`
                    part.contentType = 'text/x-test'
                }
                return part
            })
            ir.body = { type: 'multipart', parts }
        }
        return ir
    })

    for (let i = 0; i < samples.length; i += 12) {
        await Promise.all(
            samples.slice(i, i + 12).map(async (ir, index) => {
                const command = toCurl(ir, { multiline: index % 2 === 0 })
                assert.deepEqual(parseCurl(command), { ir, warnings: [] }, command)
                const received = await sendWithCurl(command)
                assert.equal(server.origin + received.path, ir.url)
                const header = received.headers.find(([name]) => name === 'x-text')
                assert.equal(header?.[1], ir.headers[0]![1], command)
                if (ir.body?.type === 'raw') {
                    assert.equal(received.body.toString(), ir.body.data, command)
                } else {
                    const type = received.headers.find(([name]) => name === 'content-type')![1]
                    assert.deepEqual(
                        splitMultipart(received.body, type).map((p) => Buffer.from(p.data, 'latin1').toString()),
                        ir.body!.parts.map((p) => p.data),
                        command
                    )
                }
            })
        )
    }
})

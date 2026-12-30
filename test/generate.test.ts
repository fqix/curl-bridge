import assert from 'node:assert/strict'
import { test } from 'node:test'
import { toCurl } from '../src/generate.ts'
import { requestToCurl } from '../src/index.ts'
import { fromRequest, toRequest } from '../src/request.ts'
import type { HttpRequestIR } from '../src/types.ts'

const base = (extra: Partial<HttpRequestIR> = {}): HttpRequestIR => ({
    method: 'GET',
    url: 'http://a.com/',
    headers: [],
    settings: {},
    ...extra
})

test('settings become curl options', () => {
    const settings = {
        followRedirects: true,
        insecure: true,
        compressed: true,
        proxy: 'http://p:1',
        timeoutMs: 1500
    }
    assert.equal(
        toCurl(base({ settings })),
        `curl 'http://a.com/' -L -k --compressed -x 'http://p:1' -m 1.5`
    )
})

test('settings adds what a Request cannot carry and overrides its redirect mode', async () => {
    const request = new Request('http://a.com')
    assert.equal(await requestToCurl(request), `curl 'http://a.com/' -L`)
    assert.equal(
        await requestToCurl(request, { settings: { followRedirects: false, insecure: true } }),
        `curl 'http://a.com/' -k`
    )
})

test('-X is omitted when the method matches the body', () => {
    const body = { type: 'raw', data: 'x' } as const
    const headers: [string, string][] = [['Content-Type', 'text/plain']]
    assert.doesNotMatch(toCurl(base({ method: 'POST', body, headers })), /-X/)
    assert.match(toCurl(base({ method: 'POST' })), /-X POST/)
    assert.match(toCurl(base({ method: 'GET', body, headers })), /-X GET/)
    assert.match(toCurl(base({ method: 'HEAD' })), /-I$/)
})

test('redact hides credentials', () => {
    const userInfo = 'u:urlsecret'
    const ir = base({
        url: `http://${userInfo}@a.com/`,
        headers: [
            ['Authorization', 'Bearer secret'],
            ['cookie', 'sid=secret'],
            ['X-Other', 'shown']
        ],
        settings: { proxy: 'http://me:p@secret@proxy:1' }
    })
    const command = toCurl(ir, { redact: true })
    assert.doesNotMatch(command, /secret/)
    assert.match(command, /X-Other: shown/)
    assert.match(command, /http:\/\/\*\*\*@proxy:1/)
    assert.match(toCurl(ir), /Bearer secret/)
})

test('untrusted content cannot become curl options or make curl read files', () => {
    const rejected: Partial<HttpRequestIR>[] = [
        { url: '-Kevil' },
        { url: '@/etc/passwd' },
        { url: 'file:///etc/passwd' },
        { method: 'GET -K evil' },
        { headers: [['X-A', 'b\r\nX-Injected: 1']] },
        { headers: [['@/etc/passwd', 'x']] },
        {
            body: {
                type: 'multipart',
                parts: [{ name: 'a', data: 'x', contentType: 'a/b;headers=@/etc/passwd' }]
            }
        },
        {
            body: {
                type: 'multipart',
                parts: [{ name: 'a', data: 'x', contentType: 'a/b;\nX-Injected:1' }]
            }
        }
    ]
    for (const extra of rejected) {
        assert.throws(() => toCurl(base(extra)), TypeError, JSON.stringify(extra))
    }
})

test('binary content needs writeFile', () => {
    const data = new Uint8Array([0, 255])
    const raw = base({ method: 'POST', body: { type: 'raw', data } })
    assert.throws(() => toCurl(raw), /pass options\.writeFile/)
    const names: string[] = []
    const writeFile = (_: Uint8Array, name: string) => (names.push(name), `/tmp/${name}`)
    assert.match(toCurl(raw, { writeFile }), /--data-binary '@\/tmp\/body\.bin'/)
    const parts = [{ name: 'f', data, filename: '../../evil.bin' }]
    toCurl(base({ method: 'POST', body: { type: 'multipart', parts } }), { writeFile })
    assert.deepEqual(names, ['body.bin', 'evil.bin'], 'suggested names contain no path')
})

test('text too long for an argument is saved when writeFile is given', () => {
    const data = 'x'.repeat(200_000)
    const headers: [string, string][] = [['Content-Type', 'text/plain']]
    const raw = base({ method: 'POST', headers, body: { type: 'raw', data } })
    const form = base({ method: 'POST', body: { type: 'multipart', parts: [{ name: 'a', data }] } })
    const writeFile = () => '/tmp/f'
    assert.match(toCurl(raw, { writeFile }), /--data-binary '@\/tmp\/f'$/)
    assert.match(toCurl(form, { writeFile }), /-F 'a=<"\/tmp\/f"'$/)
    assert.ok(toCurl(raw).includes(data))
})

test('toRequest drops headers that fetch cannot send', () => {
    const { request, warnings } = toRequest(
        base({
            headers: [
                ['Transfer-Encoding', 'chunked'],
                ['Expect', '100-continue'],
                ['Connection', 'keep-alive'],
                ['Content-Length', '99'],
                ['Host', 'a.com'],
                ['X-A', '1']
            ]
        })
    )
    assert.deepEqual([...request.headers.keys()], ['connection', 'host', 'x-a'])
    assert.equal(warnings.length, 2)
})

test('fromRequest does not consume the original Request', async () => {
    const request = new Request('http://a.com', { method: 'POST', body: 'x', redirect: 'manual' })
    const ir = await fromRequest(request)
    assert.equal(ir.settings.followRedirects, false)
    assert.equal(await request.text(), 'x')
})

test('fromRequest treats malformed multipart as a raw body', async () => {
    const headers = { 'content-type': 'multipart/form-data; boundary=x' }
    const ir = await fromRequest(new Request('http://a.com', { method: 'POST', body: 'bad', headers }))
    assert.deepEqual(ir.body, { type: 'raw', data: 'bad' })
    assert.deepEqual(ir.headers, [['content-type', 'multipart/form-data; boundary=x']])
})

test('multipart survives a round trip through Request', async () => {
    const parts = [
        { name: 'a"b', data: 'line\n中' },
        { name: 'f', data: new Uint8Array([0, 200]), filename: 'x;"y.bin', contentType: 'a/b' }
    ]
    const ir = base({ method: 'POST', body: { type: 'multipart', parts } })
    const back = await fromRequest(toRequest(ir).request)
    assert.deepEqual(back.body, ir.body)
})

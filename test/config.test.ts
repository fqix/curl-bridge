import assert from 'node:assert/strict'
import { test } from 'node:test'
import { toCurl } from '../src/generate.ts'
import { fromConfig, toConfig } from '../src/config.ts'
import { configToCurl, curlToConfig } from '../src/index.ts'
import { parseCurl } from '../src/parse.ts'

const config = (command: string) => toConfig(parseCurl(command).ir)

test('repeated headers become an array, cookies are joined', () => {
    const { headers } = config(
        `curl a.com -H 'X-A: 1' -H 'x-a: 2' -H 'X-A: 3' -H 'Cookie: a=1' -H 'cookie: b=2' -H 'Content-Length: 9'`
    )
    assert.deepEqual(headers, { 'X-A': ['1', '2', '3'], Cookie: 'a=1; b=2' })
})

test('the body is a Uint8Array over exactly its bytes', () => {
    const { body, headers } = config(`curl a.com --json '{"a":"中"}'`)
    assert.equal(new TextDecoder().decode(body), '{"a":"中"}')
    // Small files read by Node are views of a shared pool, which axios would send as a whole
    const pooled = Buffer.from([0xff, 1]).subarray(0, 2)
    const { ir } = parseCurl('curl a.com --data-binary @f', { readFile: () => pooled })
    for (const bytes of [body, toConfig(ir).body, config('curl a.com -F a=1').body]) {
        assert.equal(bytes?.byteLength, bytes?.buffer.byteLength)
    }
    assert.equal(headers['Content-Type'], 'application/json')
    assert.equal('body' in config('curl a.com'), false)
})

test('fromConfig accepts what clients and servers provide', async () => {
    const ir = await fromConfig({
        method: 'post',
        url: 'http://a.com',
        headers: { 'X-N': 1, 'X-Multi': ['a', 'b'], 'X-Null': null, 'X-False': false, 'X-U': '中' },
        body: Buffer.from('hi')
    })
    assert.deepEqual(ir, {
        method: 'POST',
        url: 'http://a.com/',
        headers: [
            ['X-N', '1'],
            ['X-Multi', 'a'],
            ['X-Multi', 'b'],
            ['X-U', '中']
        ],
        body: { type: 'raw', data: 'hi' },
        settings: {}
    })
    const viaHeaders = await fromConfig({ url: 'http://a.com', headers: new Headers({ a: '1' }) })
    assert.deepEqual(viaHeaders.headers, [['a', '1']])
    assert.equal(viaHeaders.method, 'GET')
})

test('fromConfig rejects unsupported bodies and skips HTTP/2 pseudo headers', async () => {
    for (const body of [new FormData(), new ArrayBuffer(1), { a: 1 }]) {
        await assert.rejects(fromConfig({ url: 'http://a.com', body: body as never }), /body must be/)
    }
    const { headers } = await fromConfig({ url: 'http://a.com', headers: { ':path': '/', a: '1' } })
    assert.deepEqual(headers, [['a', '1']])
})

test('multipart survives a round trip through RequestConfig', async () => {
    const { ir } = parseCurl(`curl http://a.com/ -F a=1 -F 'f="x;y";filename=b.txt'`)
    const command = toCurl(await fromConfig(toConfig(ir)))
    assert.deepEqual(parseCurl(command).ir.body, ir.body)
})

test('public functions return config, settings and warnings', async () => {
    const { config, settings, warnings } = curlToConfig(`curl -kL http://a.com --cacert x -d x`)
    assert.equal(config.method, 'POST')
    assert.deepEqual(settings, { insecure: true, followRedirects: true })
    assert.equal(warnings.length, 1)
    assert.equal(
        await configToCurl(config, { settings }),
        `curl 'http://a.com/' -H 'Content-Type: application/x-www-form-urlencoded' --data-raw x -L -k`
    )
})

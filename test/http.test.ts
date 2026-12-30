import assert from 'node:assert/strict'
import { test } from 'node:test'
import { toCurl } from '../src/generate.ts'
import { fromHttpOptions, toHttpOptions } from '../src/http.ts'
import { curlToHttpOptions, httpOptionsToCurl } from '../src/index.ts'
import { parseCurl } from '../src/parse.ts'

const options = (command: string) => toHttpOptions(parseCurl(command).ir)

test('repeated headers become an array, cookies are joined', () => {
    const { headers } = options(
        `curl a.com -H 'X-A: 1' -H 'x-a: 2' -H 'X-A: 3' -H 'Cookie: a=1' -H 'cookie: b=2' -H 'Content-Length: 9'`
    )
    assert.deepEqual(headers, { 'X-A': ['1', '2', '3'], Cookie: 'a=1; b=2' })
})

test('the body is a Buffer over exactly its bytes', () => {
    const { body, headers } = options(`curl a.com --json '{"a":"中"}'`)
    assert.ok(Buffer.isBuffer(body))
    assert.equal(body.toString(), '{"a":"中"}')
    assert.equal(headers['Content-Type'], 'application/json')
    assert.equal('body' in options('curl a.com'), false)
})

test('fromHttpOptions accepts what clients and servers provide', async () => {
    const ir = await fromHttpOptions({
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
        options: {}
    })
    const viaHeaders = await fromHttpOptions({ url: 'http://a.com', headers: new Headers({ a: '1' }) })
    assert.deepEqual(viaHeaders.headers, [['a', '1']])
    assert.equal(viaHeaders.method, 'GET')
})

test('fromHttpOptions rejects unsupported bodies and skips HTTP/2 pseudo headers', async () => {
    for (const body of [new FormData(), new ArrayBuffer(1), { a: 1 }]) {
        await assert.rejects(fromHttpOptions({ url: 'http://a.com', body: body as never }), /body must be/)
    }
    const { headers } = await fromHttpOptions({ url: 'http://a.com', headers: { ':path': '/', a: '1' } })
    assert.deepEqual(headers, [['a', '1']])
})

test('multipart survives a round trip through HttpOptions', async () => {
    const { ir } = parseCurl(`curl http://a.com/ -F a=1 -F 'f="x;y";filename=b.txt'`)
    const command = toCurl(await fromHttpOptions(toHttpOptions(ir)))
    assert.deepEqual(parseCurl(command).ir.body, ir.body)
})

test('public functions return options, transfer and warnings', async () => {
    const { options, transfer, warnings } = curlToHttpOptions(`curl -kL http://a.com --retry 1 -d x`)
    assert.equal(options.method, 'POST')
    assert.deepEqual(transfer, { insecure: true, followRedirects: true })
    assert.equal(warnings.length, 1)
    assert.equal(
        await httpOptionsToCurl(options, { transfer }),
        `curl 'http://a.com/' -H 'Content-Type: application/x-www-form-urlencoded' --data-raw x -L -k`
    )
})

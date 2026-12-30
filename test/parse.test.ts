import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CurlParseError, curlToRequest } from '../src/index.ts'
import { parseCurl } from '../src/parse.ts'

const ir = (command: string) => parseCurl(command).ir
const messages = (command: string) => parseCurl(command).warnings.map((w) => w.message)

test('Copy as cURL (bash) from Chrome', () => {
    const { ir, warnings } = parseCurl(`curl 'https://example.com/api?q=1' \\
  -H 'accept: application/json' \\
  -H 'content-type: application/json' \\
  -b 'sid=abc; theme=dark' \\
  -H 'user-agent: Mozilla/5.0' \\
  --data-raw $'{"text":"it\\'s \\u0021"}' \\
  --compressed`)
    assert.deepEqual(warnings, [])
    assert.deepEqual(ir, {
        method: 'POST',
        url: 'https://example.com/api?q=1',
        headers: [
            ['accept', 'application/json'],
            ['content-type', 'application/json'],
            ['user-agent', 'Mozilla/5.0'],
            ['Cookie', 'sid=abc; theme=dark']
        ],
        body: { type: 'raw', data: `{"text":"it's !"}` },
        options: { compressed: true }
    })
})

test('transfer options', () => {
    assert.deepEqual(ir('curl -kLx proxy:8080 -m 1.5 a.com').options, {
        insecure: true,
        followRedirects: true,
        proxy: 'proxy:8080',
        timeoutMs: 1500
    })
    assert.equal(ir('curl -k --no-insecure a.com').options.insecure, false)
})

test('curlVersion selects version dependent behavior', () => {
    const at = (curlVersion: string | undefined, command: string) =>
        parseCurl(command, curlVersion ? { curlVersion } : {}).ir
    for (const version of [undefined, '8.16.0', '10.0']) {
        assert.deepEqual(at(version, 'curl a.com --data=a=1').body, { type: 'raw', data: 'a=1' })
    }
    assert.throws(() => at('8.15.0', 'curl a.com --data=a=1'), /requires curl 8\.16\.0/)

    const cookie = 'curl a.com -b a=1 -b b=2'
    assert.equal(at('8.17.0', cookie).headers[0]![1], 'a=1;b=2')
    assert.equal(at('8.18.0', cookie).headers[0]![1], 'a=1; b=2')

    const get = `curl 'a.com?x=%4B%4b' -G -d y=%4B%4b`
    assert.equal(at('8.20.0', get).url, 'http://a.com/?x=%4B%4b&y=%4b%4b')
    assert.equal(at('8.21.0', get).url, 'http://a.com/?x=%4B%4b&y=%4B%4B')

    assert.equal(at('8.19.0', 'curl a.com/%4b').url, 'http://a.com/%4b')
    assert.equal(at('8.20.0', 'curl a.com/%4b').url, 'http://a.com/%4B')

    assert.throws(() => at('latest', 'curl a.com'), /Invalid curlVersion/)
})

test('unterminated quote in a form field is plain content and parses fast', () => {
    const content = '"' + 'a'.repeat(100_000)
    const { body } = ir(`curl a.com -F 'f=${content}'`)
    assert.ok(body?.type === 'multipart' && body.parts[0]!.data === content)
})

test('very long quoted form content', () => {
    const data = 'x'.repeat(2e7)
    const { body } = ir(`curl a.com -F 'f="${data}"'`)
    assert.ok(body?.type === 'multipart' && body.parts[0]!.data === data)
})

test('the value of an unsupported option is not taken as the URL', () => {
    assert.equal(ir('curl --retry 3 --cacert ca.pem -o out a.com').url, 'http://a.com/')
    assert.deepEqual(messages('curl --retry 3 -o out -sSv a.com'), ['Option --retry is ignored'])
})

test('files are not read unless readFile is given', () => {
    for (const args of ['-d @f', '--json @f', '-F a=@f', '-F "a=<f"', '--data-urlencode a@f', '-H @f']) {
        assert.throws(() => parseCurl(`curl a.com ${args}`), /pass options\.readFile/, args)
    }
    assert.deepEqual(ir('curl a.com --data-raw @f').body, { type: 'raw', data: '@f' })
    const readFile = (path: string) => `<${path}>\n`
    const { ir: fromFile } = parseCurl('curl a.com -d @f --data-binary @g', { readFile })
    assert.deepEqual(fromFile.body, { type: 'raw', data: '<f>&<g>\n' })
})

test('commands that would give a wrong result throw', () => {
    const cases: [string, RegExp][] = [
        ['wget a.com', /Not a curl command/],
        ['', /Not a curl command/],
        ['curl -s', /No URL/],
        ['curl a.com b.com', /Only one URL/],
        ['curl a.com --next b.com', /--next is not supported/],
        ['curl -T f a.com', /--upload-file is not supported/],
        ['curl --nope a.com', /Unknown curl option --nope/],
        ['curl a.com -H', /-H requires a value/],
        ['curl -I -d a a.com', /cannot be combined/],
        ['curl -F a=b -d a a.com', /cannot be combined/],
        ['curl ftp://a.com', /Unsupported protocol/],
        ['curl http://', /Invalid URL/],
        ['curl -m x a.com', /Invalid --max-time/],
        ['curl -m Infinity a.com', /Invalid --max-time/]
    ]
    for (const [command, message] of cases) {
        assert.throws(
            () => parseCurl(command),
            (e) => e instanceof CurlParseError && message.test(e.message),
            command
        )
    }
})

test('errors and warnings point at the argument', () => {
    const bad = `curl a.com -H 'x: 1' --nope`
    assert.throws(
        () => parseCurl(bad),
        (e) => e instanceof CurlParseError && bad.slice(e.start, e.end) === '--nope'
    )
    const command = `curl a.com --retry '3' -L`
    const [warning] = parseCurl(command).warnings
    assert.equal(command.slice(warning!.start, warning!.end), `--retry '3'`)
})

test('what cannot be represented exactly gives a warning', () => {
    assert.match(messages(`curl 'a.com/{id}'`)[0]!, /globbing/)
    assert.deepEqual(messages(`curl -g 'a.com/{id}'`), [])
    assert.match(messages('curl -u me a.com')[0]!, /prompt for the password/)
    assert.match(messages('curl -b jar.txt a.com')[0]!, /cookies from a file/)
    const digest = parseCurl('curl --digest -u me:pw a.com')
    assert.deepEqual(digest.ir.headers, [], 'digest credentials must not be sent as Basic')
    assert.equal(digest.warnings.length, 2)
})

test('curlToRequest merges the warnings of both steps', () => {
    const { request, warnings } = curlToRequest(`curl -k --retry 1 -H 'Host: b.com' a.com`)
    assert.equal(request.redirect, 'manual')
    assert.deepEqual(
        warnings.map((w) => w.message),
        [
            'Option --retry is ignored',
            'Header Host is dropped: fetch always uses the host of the URL',
            'insecure needs a custom dispatcher or agent'
        ]
    )
})

// npm install --no-save got && node example/http-clients/got.mjs
import got from 'got'
import { curlToHttpOptions, httpOptionsToCurl } from '../../src/index.ts' // use 'curl-bridge' once installed
import { startServer } from './server.mjs'

const server = await startServer()

// curl to got
const { options, transfer } = curlToHttpOptions(`curl '${server.url}/a?b=1' -H 'x-id: 7' -d n=1`)
const { url, ...rest } = options
const response = await got(url, {
    ...rest,
    // Unlike curl, got follows redirects, retries and throws on 4xx / 5xx by default
    followRedirect: transfer.followRedirects ?? false,
    retry: { limit: 0 },
    throwHttpErrors: false
})
console.log(response.body)

// got to curl: log every request from a hook
const client = got.extend({
    hooks: {
        beforeRequest: [
            async ({ method, url, headers, body }) => {
                console.log(await httpOptionsToCurl({ method, url, headers, body }, { redact: true }))
            }
        ]
    }
})
await client.post(`${server.url}/users`, { json: { name: "it's me" }, headers: { 'x-id': '8' } })
server.close()

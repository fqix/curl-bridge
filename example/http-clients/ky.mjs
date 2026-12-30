// npm install --no-save ky && node example/http-clients/ky.mjs
import ky from 'ky'
import { curlToRequest, requestToCurl } from '../../src/index.ts' // use 'curl-bridge' once installed
import { startServer } from './server.mjs'

const server = await startServer()

// ky is based on fetch, so it takes a Request directly
const { request } = curlToRequest(`curl '${server.url}/a?b=1' -H 'x-id: 7' -d n=1`)
console.log(await ky(request, { retry: 0, throwHttpErrors: false }).text())

// ky to curl: log every request from a wrapped fetch
const client = ky.create({
    fetch: async (request, init) => {
        console.log(await requestToCurl(request, { redact: true }))
        return fetch(request, init)
    }
})
await client.post(`${server.url}/users`, { json: { name: "it's me" }, headers: { 'x-id': '8' } })
server.close()

// node example/http-clients/node-http.mjs
import { createServer, request } from 'node:http'
import { curlToHttpOptions, httpOptionsToCurl } from '../../src/index.ts' // use 'curl-bridge' once installed

// Server side: log every incoming request as curl
const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const { method, headers } = req
    const url = `http://${headers.host}${req.url}`
    const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
    try {
        // Only name the file for binary content instead of saving it, since clients control the body
        const writeFile = (data, suggestedName) => suggestedName
        console.log(await httpOptionsToCurl({ method, url, headers, body }, { redact: true, writeFile }))
    } catch (error) {
        console.warn('cannot log request:', error.message)
    }
    res.end('ok')
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

// Client side: curl to node:http
const { options } = curlToHttpOptions(`curl '127.0.0.1:${server.address().port}/a?b=1' -u me:secret -d n=1`)
const { url, body, ...rest } = options
request(url, rest, (res) => {
    console.log('status:', res.statusCode)
    res.resume()
    server.close()
}).end(body)

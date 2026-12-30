// Turn a command from "Copy as cURL (bash)" in the browser into a Request and send it
// Run: node example/curl-to-request.ts
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { curlToRequest } from '../src/index.ts' // use 'curl-bridge' once installed

// A local server stands in for the real API and echoes the request
const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    res.end(`${req.method} ${req.url}\ncookie: ${req.headers.cookie}\nbody: ${body}`)
})
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
const { port } = server.address() as AddressInfo

const command = `curl 'http://127.0.0.1:${port}/api/users?page=1' \\
  -H 'content-type: application/json' \\
  -b 'sid=abc' \\
  --data-raw $'{"name":"it\\'s me"}' \\
  --insecure`

const { request, settings, warnings } = curlToRequest(command)
// Options a Request cannot express (here --insecure) are returned in settings, with a warning
console.log('settings:', settings)
for (const warning of warnings) console.log('warning:', warning.message)

const response = await fetch(request)
console.log(await response.text())
server.close()

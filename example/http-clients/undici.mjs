// npm install --no-save undici && node example/http-clients/undici.mjs
import { Agent, request } from 'undici'
import { curlToHttpOptions } from '../../src/index.ts' // use 'curl-bridge' once installed
import { startServer } from './server.mjs'

const server = await startServer()

const { options, transfer } = curlToHttpOptions(`curl -k '${server.url}/a?b=1' -H 'x-id: 7' -X PUT -d n=1`)
const { url, ...rest } = options
// undici can also apply what a Request cannot express, such as -k
const dispatcher = new Agent({ connect: { rejectUnauthorized: !transfer.insecure } })
const response = await request(url, { ...rest, dispatcher })
console.log(await response.body.text())

await dispatcher.close()
server.close()

// npm install --no-save axios && node example/http-clients/axios.mjs
import axios from 'axios'
import { curlToHttpOptions, httpOptionsToCurl } from '../../src/index.ts' // use 'curl-bridge' once installed
import { startServer } from './server.mjs'

const server = await startServer()

// curl to axios
const { options, transfer } = curlToHttpOptions(`curl '${server.url}/a?b=1' -H 'x-id: 7' --json '{"n": 1}'`)
const { body, ...rest } = options
const response = await axios({
    ...rest,
    data: body,
    // Unlike curl, axios follows redirects and throws on 4xx / 5xx by default
    maxRedirects: transfer.followRedirects ? 5 : 0,
    validateStatus: () => true
})
console.log(response.data)

// axios to curl: log every request from an interceptor, including failed ones
const client = axios.create({ baseURL: server.url })
async function log(config) {
    const { method, headers, data } = config
    try {
        const url = client.getUri(config)
        console.log(await httpOptionsToCurl({ method, url, headers, body: data }, { redact: true }))
    } catch (error) {
        console.warn('cannot log request:', error.message) // e.g. the body is a stream or FormData
    }
}
client.interceptors.response.use(
    async (res) => {
        await log(res.config)
        return res
    },
    async (error) => {
        if (error.config) await log(error.config)
        throw error
    }
)
await client.post('/users', { name: "it's me" }, { params: { page: 1 }, headers: { 'x-id': 8 } })
server.close()

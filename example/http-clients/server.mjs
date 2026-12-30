// Echo server shared by the examples in this directory
import { createServer } from 'node:http'

export async function startServer() {
    const server = createServer(async (req, res) => {
        let body = ''
        for await (const chunk of req) body += chunk
        res.end(`${req.method} ${req.url} x-id=${req.headers['x-id']} body=${body}`)
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }
}

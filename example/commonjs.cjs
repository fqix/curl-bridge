// Use the package from a CommonJS project with require
// Run: npm run build && node example/commonjs.cjs
const { curlToRequest, requestToCurl, CurlParseError } = require('curl-bridge')

async function main() {
    const { request, warnings } = curlToRequest(`curl https://example.com/api -H 'x-id: 1' -d a=1`)
    console.log(request.method, request.url, warnings)

    console.log(await requestToCurl(request))

    // Parse errors carry the position in the command
    const command = 'curl https://example.com --unknown'
    try {
        curlToRequest(command)
    } catch (error) {
        if (!(error instanceof CurlParseError)) throw error
        console.log(error.message, '->', command.slice(error.start, error.end))
    }
}

main()

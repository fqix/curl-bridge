// The same command behaves differently across curl versions; curlVersion selects the target
// Run: node example/curl-version.ts
import { curlToHttpOptions } from '../src/index.ts' // use 'curl-bridge' once installed

const command = `curl 'https://example.com/search' -G --data-urlencode 'q=中文' -b a=1 -b b=2`

for (const curlVersion of ['8.14.1', '8.24.0']) {
    const { options } = curlToHttpOptions(command, { curlVersion })
    console.log(curlVersion, options.url, options.headers)
}

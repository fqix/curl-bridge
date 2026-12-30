// Print a Request as a curl command that can be pasted into a terminal
// Run: node example/request-to-curl.ts
import { requestToCurl } from '../src/index.ts' // use 'curl-bridge' once installed

const request = new Request('https://example.com/api/users', {
    method: 'POST',
    headers: { authorization: 'Bearer my-token', 'content-type': 'application/json' },
    body: JSON.stringify({ name: "it's me" })
})
console.log(await requestToCurl(request))

// Hide credentials such as Authorization and Cookie in logs; the body is kept
console.log(await requestToCurl(request, { redact: true }))

// Hide more headers and URL parameters, and put each option on its own line
const other = new Request('https://example.com/search?token=abc&q=1', { headers: { 'x-api-key': 'secret' } })
console.log(await requestToCurl(other, { redact: { headers: ['x-api-key'], params: ['token'] }, multiline: true }))

// The conversion reads a clone, so the original Request is still usable
console.log('bodyUsed:', request.bodyUsed)

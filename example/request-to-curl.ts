// Print a Request as a curl command that can be pasted into a terminal
// Run: node example/request-to-curl.ts
import { requestToCurl } from '../src/index.ts' // use 'curl-bridge' once installed

const request = new Request('https://example.com/api/users', {
    method: 'POST',
    headers: { authorization: 'Bearer my-token', 'content-type': 'application/json' },
    body: JSON.stringify({ name: "it's me" })
})
console.log(await requestToCurl(request))

// Hide credentials such as Authorization and Cookie in logs; URL parameters and the body are kept
console.log(await requestToCurl(request, { redact: true }))

// The conversion reads a clone, so the original Request is still usable
console.log('bodyUsed:', request.bodyUsed)

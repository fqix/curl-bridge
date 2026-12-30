// The published entry points; needs `npm run build` first, which `npm test` does
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import type * as source from '../src/index.ts'

const name = 'curl-bridge'

test('import and require expose the same API', async () => {
    const viaRequire = createRequire(import.meta.url)(name) as typeof source
    const viaImport = (await import(name)) as typeof source
    for (const entry of [viaImport, viaRequire]) {
        assert.deepEqual(Object.keys(entry).sort(), [
            'CurlParseError',
            'curlToHttpOptions',
            'curlToRequest',
            'httpOptionsToCurl',
            'requestToCurl'
        ])
        const { request } = entry.curlToRequest(`curl a.com -d 'x=1'`)
        assert.match(await entry.requestToCurl(request), /--data-raw 'x=1'/)
    }
    assert.match(createRequire(import.meta.url).resolve(name), /cjs/)
})

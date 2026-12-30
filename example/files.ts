// Commands that reference files (-F name=@file), and binary content that does not fit a command line
// Run: node example/files.ts
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { curlToRequest, requestToCurl } from '../src/index.ts' // use 'curl-bridge' once installed

const dir = mkdtempSync(join(tmpdir(), 'curl-bridge-example-'))
writeFileSync(join(dir, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]))

const command = `curl https://example.com/upload -F title=logo -F file=@logo.png`

// Files are not read by default, so parsing an untrusted command cannot read local content
try {
    curlToRequest(command)
} catch (error) {
    console.log('error:', (error as Error).message)
}

// The caller decides what can be read: only files in dir here
const { request } = curlToRequest(command, {
    readFile: (path) => readFileSync(join(dir, basename(path)))
})
console.log(await request.clone().formData())

// The other way round, binary content is saved to a file that the command references
const regenerated = await requestToCurl(request, {
    writeFile: (data, suggestedName) => {
        const path = join(dir, `saved-${suggestedName}`)
        writeFileSync(path, data)
        return path
    }
})
console.log(regenerated)
rmSync(dir, { recursive: true })

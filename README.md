# curl-bridge

English | [简体中文](README.zh-CN.md)

Convert between curl commands and standard Fetch `Request` objects, in both directions. Also works with axios, got, undici, ky and `node:http`. No runtime dependencies, supports both ESM and CommonJS, runs on Node 20 or later and in browsers.

```ts
import { curlToRequest, requestToCurl } from 'curl-bridge'
// CommonJS: const { curlToRequest, requestToCurl } = require('curl-bridge')

const { request, warnings } = curlToRequest(`curl https://example.com -H 'x-id: 1' -d a=1`)
await fetch(request)

await requestToCurl(new Request('https://example.com', { method: 'POST', body: "it's" }))
// curl 'https://example.com/' -H 'content-type: text/plain;charset=UTF-8' --data-raw 'it'\''s' -L
```

## Examples

| Example | Content |
|---|---|
| [curl-to-request.ts](example/curl-to-request.ts) | Turn a command copied from the browser into a `Request` and send it |
| [paste-from-docs.ts](example/paste-from-docs.ts) | Commands from documentation, with a prompt, a variable and a here-document |
| [request-to-curl.ts](example/request-to-curl.ts) | Print a `Request` as curl, and hide credentials |
| [files.ts](example/files.ts) | File references and binary content |
| [curl-version.ts](example/curl-version.ts) | Select the target version of curl |
| [commonjs.cjs](example/commonjs.cjs) | Use `require` in a CommonJS project |
| [browser.html](example/browser.html) | Parse and format commands in a page |
| [http-clients/](example/http-clients) | axios, got, undici, ky and `node:http` |

Clone the repository, run `npm install`, then run an example such as `node example/curl-to-request.ts` (requires Node 22.18 or later). `commonjs.cjs` and `browser.html` need `npm run build` first, and the client examples need the client to be installed, as noted at the top of each file.

## API

| Function | Purpose |
|---|---|
| `curlToRequest(command, options?)` | curl → `{ request, settings, warnings }` |
| `requestToCurl(request, options?)` | `Request` → curl; async, does not consume the original `Request` |
| `curlToConfig(command, options?)` | curl → `{ config, settings, warnings }`, where `config` is a plain `{ method, url, headers, body }` and `body` is a `Uint8Array` |
| `configToCurl(input, options?)` | `{ method, url, headers, body }` → curl; async |

- `settings`: what the command sets that is not part of the HTTP message: `followRedirects`, `insecure`, `proxy`, `timeoutMs` and `compressed`.
- `warnings`: what has no effect or cannot be expressed exactly.

### Parse options

- `readFile(path)`: reads files referenced by `-d @file` or `-F name=@file`. **It is not set by default, and file references throw**, so parsing an untrusted command never reads local files.
- `env`: values for `$NAME` and `${NAME}`. Variables that are not listed are kept as is with a warning. **Do not pass all of `process.env` for untrusted commands**, since they could put any of your secrets in the request.
- `curlVersion`: interprets the command as this curl version does, such as `'8.14.1'`. Defaults to the latest version.

macOS and Linux distributions ship different curl versions. These are the known differences that affect the result:

| Behavior | Changed in | Before | After |
|---|---|---|---|
| `--name=value` syntax | 8.16.0 | Error | Accepted |
| Separator between several `-b` | 8.18.0 | `;` | `; ` |
| `%xx` in the URL path | 8.20.0 | Unchanged | Uppercased |
| `%xx` appended by `-G` | 8.21.0 | Lowercased | Uppercased |

### Generate options

- `multiline`: puts each option on its own line.
- `redact`: `true` hides the values of `Authorization`, `Cookie` and `Proxy-Authorization`, and credentials in the URL and proxy address. To hide more, pass `{ headers: ['X-Api-Key'], params: ['token'] }`; names are case-insensitive, and parameters are also hidden in `Referer`. **The body is never redacted.**
- `writeFile(data, suggestedName)`: saves content that does not fit a command line, and returns its path. It is used for binary content and for text over 100 KB. Without it, binary content throws, and long text is written inline, which may exceed the argument length limit of the system.
- `settings`: adds settings a request cannot carry. For example, `{ insecure: true }` adds `-k`.

## HTTP clients

Clients based on `fetch` take the `Request` directly. For the others, `curlToConfig` returns a config they all accept:

```ts
const { config, settings } = curlToConfig(command)
const { url, body, ...rest } = config
```

| Client | Usage | Example |
|---|---|---|
| `fetch` | `fetch(curlToRequest(command).request)` | [curl-to-request.ts](example/curl-to-request.ts) |
| ky | `ky(curlToRequest(command).request)` | [ky.mjs](example/http-clients/ky.mjs) |
| axios | `axios({ url, ...rest, data: body })` | [axios.mjs](example/http-clients/axios.mjs) |
| got | `got(url, { ...rest, body })` | [got.mjs](example/http-clients/got.mjs) |
| undici | `request(url, { ...rest, body })` | [undici.mjs](example/http-clients/undici.mjs) |
| `node:http` | `http.request(url, rest).end(body)` | [node-http.mjs](example/http-clients/node-http.mjs) |

- Redirects, proxy, ignoring certificate errors and timeout in `settings` have to be mapped to the options of the client, because every client names them differently. Unlike curl, axios and got follow redirects and throw on 4xx / 5xx by default. The examples show how to set this.
- `configToCurl` does the reverse, for example to log requests as curl from an axios interceptor, a got hook or a `node:http` server.
- Verified with axios 1.23.0, got 16.3.2, undici 8.14.1 and ky 2.3.0.

## What is supported

- Syntax: bash quoting, escapes, `$'...'`, line continuations, comments and redirections. Here-documents (`<<EOF`) and here-strings (`<<<`) are the content of `@-`. A `$` prompt, `sudo` and variable assignments before `curl` are skipped. `$(...)` and other expansions are not evaluated; they are kept as is with a warning. Windows cmd and PowerShell formats are not supported.
- Options: `-X -H -d --data-* --json -F --form-string -G -I -u -b -A -e -r -L -k -x -m -g --compressed --url --url-query --oauth2-bearer --location-trusted`.
- Options that only affect output (`-s -o -v` and so on) or the connection (`--connect-timeout --retry --http2` and so on) are silently ignored. Other known but unsupported options give a warning.
- Anything that would give a wrong result if ignored throws a `CurlParseError`: `-T`, `-K`, `--next`, several URLs, and unknown options.
- Parse errors and warnings carry `start` / `end`, pointing at the position in the command.

## Differences from curl

- A `Request` cannot express the proxy, ignoring certificate errors or the timeout, and GET / HEAD cannot have a body (this throws a `TypeError`).
- `fetch` in Node ignores `Host` and cannot send headers such as `Transfer-Encoding` and `Expect`. They are dropped with a warning. So are the headers that browsers do not let a page set, such as `Cookie`.
- URLs are normalized by the WHATWG rules. For example, `'` in the query becomes `%27`.
- When reading multipart from a `Request`, the `Content-Type` of text fields is lost, and text fields that are not UTF-8 are decoded with replacement characters.
- `User-Agent` and `Accept`, which curl adds by default, do not appear in the result.

## Development

```bash
npm test            # builds, then compares against the local bash and curl
npm run build
npm run gen:options # regenerates the option table from the curl source
```

## License

MIT. The option table is derived from the curl source, see [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).

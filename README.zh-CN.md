# curl-bridge

[English](README.md) | 简体中文

curl 命令与标准 Fetch `Request` 双向转换。也可以配合 axios、got、undici、ky 和 `node:http` 使用。零运行时依赖，同时支持 ESM 和 CommonJS，可在 Node 20 及以上和浏览器中运行。

```ts
import { curlToRequest, requestToCurl } from 'curl-bridge'
// CommonJS: const { curlToRequest, requestToCurl } = require('curl-bridge')

const { request, warnings } = curlToRequest(`curl https://example.com -H 'x-id: 1' -d a=1`)
await fetch(request)

await requestToCurl(new Request('https://example.com', { method: 'POST', body: "it's" }))
// curl 'https://example.com/' -H 'content-type: text/plain;charset=UTF-8' --data-raw 'it'\''s' -L
```

## 例子

| 例子 | 内容 |
|---|---|
| [curl-to-request.ts](example/curl-to-request.ts) | 把浏览器里复制的命令转成 `Request` 并发送 |
| [paste-from-docs.ts](example/paste-from-docs.ts) | 从文档复制的命令，带提示符、变量和 here-document |
| [request-to-curl.ts](example/request-to-curl.ts) | 把 `Request` 打印成 curl，并隐藏凭据 |
| [files.ts](example/files.ts) | 文件引用和二进制内容 |
| [curl-version.ts](example/curl-version.ts) | 指定目标 curl 版本 |
| [commonjs.cjs](example/commonjs.cjs) | 在 CommonJS 项目里用 `require` |
| [browser.html](example/browser.html) | 在网页里解析和格式化命令 |
| [http-clients/](example/http-clients) | axios、got、undici、ky 和 `node:http` |

克隆仓库并执行 `npm install` 后即可运行，如 `node example/curl-to-request.ts`（需要 Node 22.18 及以上）。`commonjs.cjs` 和 `browser.html` 要先执行 `npm run build`，各 HTTP 库的例子要先安装对应的库，命令写在文件开头。

## API

| 函数 | 作用 |
|---|---|
| `curlToRequest(command, options?)` | curl → `{ request, settings, warnings }` |
| `requestToCurl(request, options?)` | `Request` → curl，异步，不消费原 `Request` |
| `curlToConfig(command, options?)` | curl → `{ config, settings, warnings }`，`config` 是普通对象 `{ method, url, headers, body }`，`body` 是 `Uint8Array` |
| `configToCurl(input, options?)` | `{ method, url, headers, body }` → curl，异步 |

- `settings`：命令里不属于 HTTP 报文的设置：`followRedirects`、`insecure`、`proxy`、`timeoutMs`、`compressed`。
- `warnings`：没有生效或无法准确表达的内容。

### 解析选项

- `readFile(path)`：读取 `-d @file`、`-F name=@file` 引用的文件。**默认不提供，遇到文件引用时抛错**，避免解析外部命令时读到本地文件。
- `env`：`$NAME` 和 `${NAME}` 的值。没有列出的变量保留原文并给出警告。**解析外部命令时不要传入整个 `process.env`**，否则命令可以把你的任意密钥放进请求。
- `curlVersion`：按哪个版本的 curl 解释命令，如 `'8.14.1'`，默认按最新版本。

macOS 与各 Linux 发行版自带的 curl 版本不同，已知会影响结果的差异有：

| 行为 | 分界版本 | 之前 | 之后 |
|---|---|---|---|
| `--name=value` 写法 | 8.16.0 | 报错 | 接受 |
| 多个 `-b` 的连接符 | 8.18.0 | `;` | `; ` |
| URL 路径中的 `%xx` | 8.20.0 | 原样 | 转大写 |
| `-G` 追加的 `%xx` | 8.21.0 | 转小写 | 转大写 |

### 生成选项

- `multiline`：每个选项单独一行。
- `redact`：传 `true` 时，隐藏 `Authorization`、`Cookie`、`Proxy-Authorization` 的值，以及 URL 和代理地址中的用户名密码。要隐藏更多内容，传 `{ headers: ['X-Api-Key'], params: ['token'] }`，名称不区分大小写，`Referer` 里的同名参数也会隐藏。**body 始终不处理。**
- `writeFile(data, suggestedName)`：保存不适合写进命令行的内容，返回路径，用于二进制内容和超过 100 KB 的文本。不提供时，遇到二进制内容会抛错，长文本则直接写进命令，可能超过系统的参数长度上限。
- `settings`：补充请求本身带不了的设置，如 `{ insecure: true }` 会加上 `-k`。

## 配合 HTTP 库使用

基于 `fetch` 的库直接接受 `Request`。其他库用 `curlToConfig`，它返回各库都接受的配置：

```ts
const { config, settings } = curlToConfig(command)
const { url, body, ...rest } = config
```

| 库 | 用法 | 例子 |
|---|---|---|
| `fetch` | `fetch(curlToRequest(command).request)` | [curl-to-request.ts](example/curl-to-request.ts) |
| ky | `ky(curlToRequest(command).request)` | [ky.mjs](example/http-clients/ky.mjs) |
| axios | `axios({ url, ...rest, data: body })` | [axios.mjs](example/http-clients/axios.mjs) |
| got | `got(url, { ...rest, body })` | [got.mjs](example/http-clients/got.mjs) |
| undici | `request(url, { ...rest, body })` | [undici.mjs](example/http-clients/undici.mjs) |
| `node:http` | `http.request(url, rest).end(body)` | [node-http.mjs](example/http-clients/node-http.mjs) |

- `settings` 里的重定向、代理、忽略证书和超时要自己对应到各库的选项，因为叫法各不相同。与 curl 不同，axios 和 got 默认跟随重定向，遇到 4xx / 5xx 会抛错，例子里有对应的设置。
- `configToCurl` 是反方向，比如在 axios 拦截器、got hook 或 `node:http` 服务端把请求打印成 curl。
- 已用 axios 1.23.0、got 16.3.2、undici 8.14.1、ky 2.3.0 验证。

## 支持范围

- 语法：bash 的引号、转义、`$'...'`、续行、注释和重定向。here-document（`<<EOF`）和 here-string（`<<<`）作为 `@-` 的内容。`curl` 之前的 `$` 提示符、`sudo` 和变量赋值会跳过。`$(...)` 等其他展开不执行，保留原文并给出警告。不支持 Windows cmd / PowerShell 格式。
- 选项：`-X -H -d --data-* --json -F --form-string -G -I -u -b -A -e -r -L -k -x -m -g --compressed --url --url-query --oauth2-bearer --location-trusted`。
- 只影响输出（`-s -o -v` 等）或连接（`--connect-timeout --retry --http2` 等）的选项直接忽略；其他认识但不支持的选项给出警告。
- 忽略后结果会出错的情况直接抛 `CurlParseError`：`-T`、`-K`、`--next`、多个 URL、未知选项。
- 解析时的错误和警告都带 `start` / `end`，指向命令中的位置。

## 与 curl 的差别

- `Request` 不能表达代理、忽略证书和超时，GET / HEAD 也不能带 body（会抛 `TypeError`）。
- Node 的 `fetch` 会忽略 `Host`，也不能发送 `Transfer-Encoding`、`Expect` 等 header，转换时去掉并给出警告。浏览器不允许网页设置的 header（如 `Cookie`）也一样。
- URL 按 WHATWG 规则规范化，如 query 中的 `'` 会变成 `%27`。
- 从 `Request` 读取 multipart 时，文本字段自带的 `Content-Type` 会丢失，非 UTF-8 的文本字段会被解码成替换字符。
- curl 自己默认添加的 `User-Agent`、`Accept` 不出现在结果中。

## 开发

```bash
npm test            # 先构建，再调用本机的 bash 和 curl 做对照
npm run build
npm run gen:options # 从 curl 源码重新生成选项表
```

## 许可证

MIT。选项表来自 curl 源码，见 [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)。

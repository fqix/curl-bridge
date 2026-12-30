// Commands as documentation shows them: with a prompt, a variable and a here-document
// Run: node example/paste-from-docs.ts
import { curlToConfig } from '../src/index.ts' // use 'curl-bridge' once installed

const command = `$ curl https://api.example.com/v1/messages \
  --oauth2-bearer "$API_TOKEN" \
  --json @- <<'EOF'
{
  "text": "it's $5"
}
EOF`

// Without env, the variable is kept as is and a warning points at it
const { warnings } = curlToConfig(command)
for (const { message, start, end } of warnings) console.log(command.slice(start, end), '->', message)

// Pass only the variables the command needs, not all of process.env
const { config } = curlToConfig(command, { env: { API_TOKEN: 'my-token' } })
console.log(config.method, config.url, config.headers)
console.log(new TextDecoder().decode(config.body))

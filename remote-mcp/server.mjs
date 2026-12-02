// AgentShot for Claude and ChatGPT on the web, as a plain Node server (Node 24 runs the .ts files as they are), in
// Kubernetes next to the account service; its settings come from the environment (gateway/k8s/remote-mcp.yaml).
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { remoteMcp } from './src/host.ts'
import { People } from './src/people.ts'
import { addVideo } from './src/intake.ts'
// the tools a cloud worker lists, made from the app's code (test/remote-mcp-tools.test.ts keeps it up to date)
import tools from './tools.json' with { type: 'json' }

const need = name => { const v = process.env[name]; if (!v) throw new Error(`Set ${name} (see remote-mcp/README.md).`); return v }
const clerk = need('CLERK_ISSUER')
// the editor page, built by scripts/build-mcp-app.mjs (the Dockerfile builds it beside this file)
const html = readFileSync(process.env.EDITOR_PAGE || new URL('./editor.html', import.meta.url), 'utf8')

const server = createServer(remoteMcp({
  publicUrl: need('PUBLIC_URL'),
  clerk,
  people: new People({ clerk, account: need('ACCOUNT_URL') }),
  secret: need('LINK_SECRET'),
  page: () => html,
  addVideo: (worker, url, dir) => addVideo(worker, url, dir),
  tools,
}))
// Google's load balancer keeps a connection to us open for up to 10 minutes and sends the next request down it; Node
// closes an idle one after 5 seconds, and a request sent as it closes comes back to the chat as "Bad Gateway". Keep
// them open longer than the balancer does.
server.keepAliveTimeout = 620_000
server.headersTimeout = 621_000
server.listen(Number(process.env.PORT || 8080), () => console.log('remote-mcp listening'))

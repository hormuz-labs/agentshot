// remote-mcp for the cluster, as the account service ships (gateway/k8s/deploy-remote-mcp.sh): the server bundled into one
// file with the MCP SDK, and the editor page beside it. Two ConfigMaps, each under Kubernetes' 1 MiB.
import { build } from 'esbuild'
import { mkdir, stat } from 'node:fs/promises'
import { writeEditorPage } from './build-mcp-app.mjs'

await mkdir('out/remote-mcp', { recursive: true })
await build({
  entryPoints: ['remote-mcp/server.mjs'], outfile: 'out/remote-mcp/server.mjs',
  bundle: true, platform: 'node', format: 'esm', target: 'node24', logLevel: 'warning',
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
})
await writeEditorPage('out/remote-mcp/editor.html')
for (const f of ['server.mjs', 'editor.html']) {
  const { size } = await stat(`out/remote-mcp/${f}`)
  if (size > 1000 * 1024) throw new Error(`out/remote-mcp/${f} is ${size} bytes: too big for a ConfigMap.`)
  console.log(`out/remote-mcp/${f}: ${(size / 1024).toFixed(0)} KB`)
}

#!/usr/bin/env bash
# Deploy remote-mcp (AgentShot in Claude and ChatGPT on the web) to the current kubectl context. First time: set up
# Clerk, DNS and the secrets as remote-mcp/README.md says, and point mcp.agentshot.si at the remote-mcp service.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
node "$root/scripts/build-remote-mcp.mjs"
kubectl -n manul create configmap remote-mcp-code --from-file=server.mjs="$root/out/remote-mcp/server.mjs" --dry-run=client -o yaml | kubectl apply --server-side --force-conflicts -f -
kubectl -n manul create configmap remote-mcp-page --from-file=editor.html="$root/out/remote-mcp/editor.html" --dry-run=client -o yaml | kubectl apply --server-side --force-conflicts -f -
kubectl apply -f "$root/gateway/k8s/remote-mcp.yaml"
kubectl -n manul rollout restart deployment/remote-mcp
kubectl -n manul rollout status deployment/remote-mcp --timeout=180s

# AgentShot plugin for Claude Code

Edit video from Claude Code with AgentShot's own tools: the transcript, the measurements, the timeline, motion clips
and exports. Claude edits the project you have open in AgentShot, and each new cut arrives there as a Before / After
to keep or send back. Your footage stays on your computer.

Tracking issue: [hormuz-labs/agentshot#140](https://github.com/hormuz-labs/agentshot/issues/140).

## Install

```
/plugin marketplace add hormuz-labs/agentshot
/plugin install agentshot@agentshot
```

Then, in AgentShot, open **Settings → Keys** and switch on **Edit from Claude Code or Codex**. There's no code or
password to copy: the plugin reads what it needs from AgentShot each time.

Use the plugin *or* AgentShot's **Add to Claude Code** button, not both: they're the same server under the same name.

**Updates:** Claude Code doesn't update plugins from marketplaces other than Anthropic's own unless you ask it to. Turn
on auto-update once (`/plugin` → **Marketplaces** → **agentshot** → enable auto-update), or update by hand with
`claude plugin update agentshot@agentshot`.

## How it works

```
Claude Code ──stdio──▶ plugin launcher ──HTTP, 127.0.0.1, token──▶ AgentShot's MCP server (src/main/mcp.ts)
```

- The server is the one built into AgentShot (`src/main/mcp.ts`). It's off until switched on, listens on this
  computer only, refuses web pages and other hosts, and needs the token AgentShot makes.
- `bin/agentshot-mcp.mjs` is the launcher. It's the Node twin of the app's Rust launcher (`scripts/launcher`), so it
  runs wherever Claude Code does, Windows included, straight from the plugin folder. For every message it reads the
  port and token from AgentShot's state file (`outside.json` in AgentShot's settings folder), so the token is never
  in Claude Code's settings and a new one needs no new setup.
- While AgentShot is closed it still answers `initialize`, `ping` and the tool list (as AgentShot last gave it), so
  starting a chat doesn't open the editor. The first real request opens AgentShot in the background on macOS (or the
  app at `AGENTSHOT_APP` elsewhere) and waits for it. When editing from agents is switched off, it says how to
  switch it on.
- The `edit-video` skill tells Claude the setup and the workflow.

Environment: `AGENTSHOT_STATE` (the state file, when it isn't in the usual place), `AGENTSHOT_APP` (the app to open),
`AGENTSHOT_FROM` (who AgentShot says is at work; the plugin sets "Claude Code").

## What it runs and sends

- **It runs one thing:** `node bin/agentshot-mcp.mjs`, the launcher in this folder (built from `src/`, not minified).
  It starts nothing else, except AgentShot itself when it's closed: on macOS by opening the installed AgentShot app,
  elsewhere only the app named in `AGENTSHOT_APP`.
- **It reads two files:** AgentShot's `outside.json` (whether editing from agents is on, the port and the token) and
  `outside-tools.json` (the tool list AgentShot last gave), both in AgentShot's settings folder.
- **It connects to one place:** AgentShot's own MCP server at `http://127.0.0.1:<port>/mcp` on your computer. It
  passes Claude Code's messages there unchanged and passes the answers back. Nothing goes to any other host, and the
  plugin itself sends nothing to Anthropic, AgentShot's makers or anyone else.
- **It keeps nothing:** no logs, no files, no credentials of its own. The token stays in AgentShot's file and is
  never written to Claude Code's settings.

What Claude does with AgentShot's tools happens in AgentShot, under its own settings: your footage stays on your
computer, and the AI model AgentShot uses is the one you chose there.

## Developing

The sources are in `src/`. `bin/agentshot-mcp.mjs` is a committed, dependency-free bundle, because Claude Code
installs plugins without running `npm install`. Rebuild it after changing the sources:

```
npm run plugin:build
```

**Every change to the plugin needs a new version.** Raise `version` in `.claude-plugin/plugin.json` (it's set there
only): installed copies are cached by version, so a change under the same version never reaches anyone. CI fails a
pull request that changes `plugin/` without raising it (`scripts/check-plugin-version.mjs`); only this README is
exempt.

`test/plugin-launcher.test.ts` drives the launcher against AgentShot's real MCP server. `test/plugin-packaging.test.ts`
checks the manifests and runs the bundle end to end, and fails when the bundle is stale.

## ChatGPT & Claude on the web

ChatGPT Apps and Claude on the web connect to AgentShot's hosted MCP server over HTTPS rather than starting a local
process: see [remote-mcp/README.md](../remote-mcp/README.md) (`https://mcp.agentshot.si/mcp`).

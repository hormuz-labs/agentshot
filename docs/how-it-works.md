# How AgentShot works

What happens between “cut the ums” and a film you can accept, and what keeps your footage on your computer while it does.
For how to use the app, see the [user guide](user-manual.md). For running it from source, see
[CONTRIBUTING.md](../CONTRIBUTING.md).

- [From a note to a cut](#from-a-note-to-a-cut)
- [What makes each request possible](#what-makes-each-request-possible)
- [Filming a product](#filming-a-product)
- [What the agent can reach](#what-the-agent-can-reach)
- [Editing from another agent](#editing-from-another-agent)
- [How the phone reaches your computer](#how-the-phone-reaches-your-computer)
- [What's in the repository](#whats-in-the-repository)

## From a note to a cut

A language model can't watch video. So before it decides anything, AgentShot turns your film into things a model can
read: the words, the voices, the shots, the faces, the beat. All of that is measured on your computer. The model reads
the result, writes an edit, and AgentShot renders it.

```mermaid
flowchart LR
  F[Your footage] --> L["Listen<br/>every word, timed"]
  F --> W["Watch<br/>shots, voices, faces, beats"]
  L --> M["Your model<br/>reads text and stills"]
  W --> M
  M --> E["Edit<br/>a timeline, not pixels"]
  E --> R["Render<br/>only what changed"]
  R --> P{"Before / After"}
  P -- Accept --> V[A new version]
  P -- Reject --> M
```

1. **It listens.** whisper.cpp ships inside the app and transcribes every word with its timing. Raw Whisper word times
   drift by seconds over music, so AgentShot re-times each word with DTW token timestamps and cuts in the silence
   *between* words. That's why “drop the second take” lands on the right syllable.
2. **It watches.** One decode pass through one FFmpeg filter graph measures shots, camera shake, exposure, black and
   frozen frames, loudness and silence. Then it works out:
   - **who speaks when:** sherpa-onnx diarization, regrouped so a two-hour film comes out as its main voices rather
     than hundreds of fragments.
   - **where the subject is:** faces (YuNet) and objects (YOLOX), tracked shot by shot.
   - **where the beat falls:** tempo, bars and drops, from aubio.
3. **It thinks, with your model.** Claude, Gemini, GPT or any OpenAI- or Anthropic-compatible endpoint, picked per
   project. The model gets your notes, the transcript, the measurements and the still frames it
   asks to look at. It never gets the video file.
4. **It edits a timeline, not your pixels.** Cuts, titles, lower thirds, captions, music and reframes are written into
   an edit you can still change by hand. Titles are real typography, so you can drag, resize or retype any word on the
   picture afterwards.
5. **It renders only what changed.** If an edit only cuts one H.264 file, the untouched stretches between keyframes are
   copied as they are, and only the frames around each cut are encoded again. A few cuts in a long film take seconds.
   Working cuts use your graphics chip when AgentShot supports it, and the processor otherwise: see
   [GPU encoders](../CONTRIBUTING.md#gpu-encoders).
6. **It proposes, and you decide.** Nothing is overwritten. Each project keeps its own history as a git repository
   inside its folder (isomorphic-git, so git doesn't have to be installed), and every version you accepted is one click
   away.

It also knows how different films are cut: talking heads, tutorials, Shorts and Reels, promos, montages, motion graphics,
cleanup and repair. These [skills](../resources/skills) are plain files you can read and change.

## What makes each request possible

| You say | What makes it work |
| --- | --- |
| “cut the ums and the false starts” | a word-level transcript, with cuts placed in the silence between words |
| “keep only Ravi's answers” | diarization: who speaks when, each voice named once |
| “blur this” *(with a box)* | the box and the time range travel with the note |
| “make a 9:16 for Reels” | a crop path that follows the face or subject, shot by shot |
| “cut to the beat after the drop” | the beat grid, bars and energy curve of the track |
| “name on screen when she introduces herself” | lower thirds designed as HTML/CSS, timed to the words |
| “music under it, quieter when I talk” | the mix ducks under speech, and you hear it live before anything renders |
| “sync the second camera” | audio cross-correlation (GCC-PHAT) with clock-drift fitting |
| “captions are always yellow” | memory: said once, every later project knows |
| “send this to Premiere” | the cut as FCPXML, Premiere XML and OpenTimelineIO, with its footage: every cut keeps its in and out points |
| “find the bit with the dog” | a search across every file: faces and objects by sight, speech by its words, and the agent's own notes on each file |
| “loud enough for YouTube” | the export is measured and brought to the level online video plays at, with one change of level that can't clip |
| “find me some music for this” | a track from the web is added only with the page it came from and its licence, kept in `media/Sources.txt` |
| “put @logo.png bottom right” | <kbd>@</kbd> picks any file, kept version or title by name |

## Filming a product

Ask for a walkthrough of a web app and AgentShot tries the product first, without filming, then shows a storyboard: one
line per step, with what it will do and what the voice will say. Once you approve it, it films the whole thing in one
take in your own Chrome, where you're already signed in, and edits the take:

- the time it spent thinking is cut, and slow loads are sped through
- each step holds until its line is said
- it zooms in on what's being done, with a cursor gliding into each click

Notes like “tighter” or “say step 3 differently” don't film anything again. Filming goes through
[BrowserSkill](https://github.com/Tencent/BrowserSkill). Turning on Chrome's remote debugging gives up to 60 frames a
second instead of about 10. Filming pauses while you sign in. [Product walkthroughs](product-walkthrough.md) has the
details.

## What the agent can reach

The agent runs on a pi-durable harness backed by SQLite, so a conversation, and the tool call it was in the middle of,
survives a crash or a quit.

- **Files.** Its file tools reach the project folder, temporary folders and AgentShot's own bundled tools. They refuse
  your home folder, other projects and AgentShot's settings.
- **Shell.** On macOS and Linux its commands run inside the operating system's sandbox (Seatbelt and Landlock), with
  the same limits. Windows has no such sandbox in AgentShot yet.
- **Keys.** They're encrypted with your system's keychain.
- **The web.** The agent has a browser of its own. It uses your Chrome only if you switch that on, or to film a
  walkthrough.

## Editing from another agent

AgentShot is also an MCP server, so Claude Code, the Claude app, Codex or another agent can edit the project you have
open with AgentShot's own tools. It listens on your computer only, needs a password AgentShot makes, and is off until you
switch it on under **Settings → Keys**. The Claude app and Codex reach it through a small launcher (`agentshot-mcp`, in
Rust), which opens AgentShot when it's closed and ships for macOS and Linux for now. The
[Claude Code plugin](../plugin/README.md) brings its own launcher, which runs on Windows too.

## How the phone reaches your computer

The phone app doesn't edit anything itself. It's a remote for the editor on your computer.

Your computer and your phone both join a private network that AgentShot builds into each app: a userspace WireGuard node
(tsnet) talking to AgentShot's Headscale server. There's no Tailscale to install, no IP address to type and no port to
forward. The phone pins your computer's TLS certificate, so the connection is encrypted end to end even inside that
network. On the same Wi-Fi it goes direct.

Projects, conversations and films are kept on the phone, and only what changed on the computer comes over the network
again, so anything kept still plays with no signal. With your computer off, the phone can work on AgentShot Cloud: see
[cloud workers](cloud-workers.md). Reaching your computer away from home and AgentShot Cloud are on Android for now; an
iPhone connects on the same Wi-Fi.

## What's in the repository

| | |
| --- | --- |
| [`src/`](../src) | the desktop app: Electron and React, the agent and its tools (`src/main/agent.ts`), the media pipeline |
| [`mobile/`](../mobile/README.md) | the phone app, in Flutter, with the private-network node built in |
| [`plugin/`](../plugin/README.md) | the Claude Code plugin |
| [`scripts/`](../scripts) | builds of the native helpers: `agentshot-mesh` (tsnet), `-mcp` (the launcher other agents start), `-speakers` (sherpa-onnx), `-vision` (YuNet, YOLOX), `-beats` (aubio), `-fence` (Landlock), whisper.cpp, FFmpeg |
| [`account/`](../account/README.md) | the account service: sign-in, credits, your computers, the private network's keys |
| [`gateway/`](../gateway/README.md) | the AI gateway behind AgentShot's credits |
| [`site/`](../site/README.md) | [agentshot.si](https://agentshot.si) |

[CONTRIBUTING.md](../CONTRIBUTING.md#how-it-fits-together) maps the desktop app folder by folder, and
[workspace and hosting](workspace.md) covers how the services run.

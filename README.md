<h1 align="center">
  <img src="build/icons/256x256.png" width="84" alt=""><br>
  AgentShot
</h1>

<p align="center">
  <b>The video studio you talk to.</b><br>
  Drop in your footage and say what should change.<br>
  AgentShot makes the edit on your computer and shows you before and after.
</p>

<p align="center">
  <a href="https://github.com/hormuz-labs/agentshot/releases/latest/download/AgentShot-arm64.dmg"><img src="docs/readme-dl-mac.png" alt="Download for Mac" height="44"></a>
  <a href="https://github.com/hormuz-labs/agentshot/releases/latest/download/AgentShot-windows-x64-Setup.exe"><img src="docs/readme-dl-windows.png" alt="Download for Windows" height="44"></a>
  <a href="#install"><img src="docs/readme-dl-linux.png" alt="Download for Linux" height="44"></a>
</p>

<p align="center"><sub>Free and open source · <a href="#install">Intel Mac, Homebrew and apt</a></sub></p>

<p align="center">
  <a href="https://agentshot.si/"><img src="docs/readme-film.webp" alt="Five notes and what each one does. “Cut the ums and pauses”: the pauses fall out of the sentence. “Make it vertical, add captions”: a wide shot becomes 9:16 with captions. “Zoom in on the bride”: a box on the picture, and the camera goes there. “Make it golden hour”: a grey castle turns warm. “Cut it to the beat”: travel shots, cut on the music." width="100%"></a>
</p>

<p align="center"><sub><a href="https://agentshot.si/"><b>Watch it with sound</b></a> (52 seconds). Footage: <a href="https://www.youtube.com/watch?v=JiCvwiiyjOY">Dee Shanell TV</a> and <a href="https://www.youtube.com/watch?v=D3cAyFmhi_M">Isa Sung</a>, <a href="https://creativecommons.org/licenses/by/4.0/">CC BY</a>, edited. They haven't endorsed AgentShot. The message box is drawn for the film.</sub></p>

## How you use it

1. **Say it.** Type what you'd tell an editor: “cut the ums”, “make this a Short with captions”.
2. **Or point at it.** Draw a box on the picture or drag across the timeline, and write your note there. It applies to that spot and that moment.
3. **Accept it or reject it.** Every edit comes back with a Before and an After. Your original is never changed, and every version you accept stays in the project.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/dark.png">
    <img src="docs/chat.png" alt="AgentShot's window. On the left, the note “Make it cinematic, and put his name on screen”, the steps AgentShot took and its reply. On the right, the edited shot of a Pallas's cat with the title “Timofey”, a Before / After switch, and Reject and Accept buttons above a timeline." width="100%">
  </picture>
</p>

<p align="center"><sub>The conversation is staged for the screenshot; the edit is a real render. Timofey the Pallas's cat, Moscow Zoo, <a href="https://commons.wikimedia.org/wiki/File:%D0%9C%D0%B0%D0%BD%D1%83%D0%BB_%D0%A2%D0%B8%D0%BC%D0%BE%D1%84%D0%B5%D0%B9_%D0%BD%D0%B0_%D1%80%D0%B0%D0%B7%D0%B6%D0%B8%D1%80%D0%BE%D0%B2%D0%BA%D0%B5.webm">CC BY 4.0</a>, edited.</sub></p>

## What you can ask for

| You have | You can say |
| --- | --- |
| You, talking to camera | “Cut the ums, false starts and long pauses.” |
| A podcast or a stream | “Find the 3 best moments and make each a vertical Short with captions.” |
| An interview | “Keep only Ravi's answers, and put his name on screen the first time he speaks.” |
| Two cameras | “Sync the second camera, and cut to whoever is talking.” |
| Something that shouldn't be in the shot | “Blur this”, with a box drawn around it. |
| Travel clips and a song | “Cut it to the beat after the drop.” |
| A web app, and no footage | “A walkthrough of app.example.com: sign up and make a first project.” It films this in your own Chrome and narrates it. |
| Only an idea | “Reveal our logo in our colours, like this example.” There are [233 examples](https://agentshot.si/examples/) to start from. |
| An editor who'll finish it | “Send this to Premiere.” Resolve and Final Cut work too, and every cut can still be trimmed. |

## Before you install

**It needs an AI model, and you choose which.** Set it up under **Settings → Keys**, in one of three ways:

- Sign in with the **Claude or ChatGPT plan** you already have.
- Paste an **API key** for Claude, Gemini or OpenAI, or add any compatible endpoint, including a server of your own.
- Sign in to AgentShot and use **credits**. A new account starts with 1,000.

A plan covers the editing. AI voices, music and images need a key or credits.

**The app is free.** There's no watermark, and no AgentShot account unless you want credits, the cloud or your phone away from home. You pay only for the model you use, and for cloud jobs if you start any.

**Your video files stay on your computer.** Transcribing, analysing and rendering happen there. The model gets your notes, the transcript, the measurements and the still frames it asks to see. A film leaves your computer only if you start a cloud job or choose to work on a cloud machine. Crash reports and usage statistics are [off until you tick them](telemetry/README.md).

**Some things aren't there yet.** It can't publish to YouTube or generate camera shots, and the phone app is still in testing. The [roadmap](ROADMAP.md) has the rest.

## Install

| Your computer | Get it |
| --- | --- |
| **Mac** | [Apple silicon](https://github.com/hormuz-labs/agentshot/releases/latest/download/AgentShot-arm64.dmg) or [Intel](https://github.com/hormuz-labs/agentshot/releases/latest/download/AgentShot-x64.dmg), or `brew install hormuz-labs/tap/manul` |
| **Windows** 10 (1903+) or 11, x64 | [Installer](https://github.com/hormuz-labs/agentshot/releases/latest/download/AgentShot-windows-x64-Setup.exe). If SmartScreen asks, choose **More info → Run anyway** |
| **Debian, Ubuntu** | The apt commands below |
| **Other Linux** | The AppImage from the [latest release](https://github.com/hormuz-labs/agentshot/releases/latest) |

```bash
curl -fsSL https://apt.agentshot.si/manul.gpg | sudo gpg --batch --yes --dearmor -o /usr/share/keyrings/manul.gpg &&
echo "deb [signed-by=/usr/share/keyrings/manul.gpg] https://apt.agentshot.si stable main" | sudo tee /etc/apt/sources.list.d/manul.list &&
sudo apt update && sudo apt install manul
```

Then open AgentShot, set up a model, drop in a video and say what you want. The **[user guide](docs/user-manual.md)** covers the rest.

## How it works

A language model can't watch a video. So AgentShot measures your footage first, on your computer: every word and when it's said, who is speaking, where each shot starts, where the faces are, where the beat falls. The model reads those measurements and writes an edit. That's how “cut the ums” lands in the silence between two words.

The edit is a timeline of cuts, titles and sound, so you can still change any of it by hand. [How it works, in detail](docs/how-it-works.md) goes from the transcript to the render.

**Already in Claude Code or Codex?** Your agent can edit the project you have open in AgentShot, and its edits arrive as a Before and an After like any other. Switch on **Settings → Keys → Edit from Claude Code or Codex**, and add it from there. In Claude Code you can also install [the plugin](plugin/README.md):

```
/plugin marketplace add hormuz-labs/agentshot
/plugin install agentshot@agentshot
```

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) gets you running from source, and the [roadmap](ROADMAP.md) lists what's open. Bugs and ideas go in [issues](https://github.com/hormuz-labs/agentshot/issues). If AgentShot saves you an evening of editing, a star helps other people find it.

## Custom work

Want it done for you? We make films to order, and fit AgentShot to the way your team works. Write to **[work@agentshot.si](mailto:work@agentshot.si)**.

---

<p align="center">
  <a href="docs/user-manual.md">User guide</a> ·
  <a href="docs/user-manual.md#7-on-your-phone">Phone app</a> ·
  <a href="https://agentshot.si/compare/">Compared with other editors</a> ·
  <a href="https://agentshot.si/pricing/">Pricing</a> ·
  <a href="mailto:support@agentshot.si">Support</a>
</p>

<p align="center"><sub><a href="LICENSE">GNU GPL v3 or later</a> · <a href="THIRD_PARTY_NOTICES.md">Third-party notices</a> · <a href="TRADEMARKS.md">Names and logos</a> · Made by <a href="https://github.com/hormuz-labs">Hormuz Labs</a></sub></p>

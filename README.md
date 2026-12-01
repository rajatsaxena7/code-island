# Code Island 🏝️

**A Dynamic Island for Claude Code on Windows.**
See what every Claude Code session is doing, approve or deny tool calls with one click without leaving your editor, and keep music, a focus timer and system stats a hover away.

<!-- Add a demo GIF here: ![Code Island demo](docs/demo.gif) -->

## Features

- **Live activity:** a small notch at the top of your screen always shows the most important thing right now: approval needed → Claude working → focus timer → music playing → clock.
- **One-click approvals:** when Claude Code asks for permission, the island opens with the exact command and **Allow** / **Deny** / *Answer in terminal* buttons.
- **All your sessions:** every running Claude Code session with its project, current step and elapsed time, plus today's prompts, tool calls, approvals and finished tasks.
- **Now playing:** works with Spotify, YouTube in Chrome/Edge and any app that uses Windows media controls. Shows cover art and progress, with play/pause/skip.
- **Focus timer:** 15 / 25 / 50 minutes, with a countdown ring in the notch and a soft chime when it's done.
- **System:** CPU, RAM and battery at a glance.
- **Out of your way:** clicks pass through everywhere except the island, and it never steals keyboard focus.

## Requirements

- Windows 10 or 11
- [Node.js](https://nodejs.org) 18+
- [Claude Code](https://docs.claude.com/en/docs/claude-code)

## Install

```sh
git clone https://github.com/rajatsaxena7/code-island.git
cd code-island
npm install
npm run setup   # adds the hooks to ~/.claude/settings.json (a backup is saved next to it)
npm start
```

Then restart any open Claude Code sessions so they pick up the hooks.

Right-click the island for **Launch at startup**, **Clear finished sessions** and **Quit**.

## How it works

```
Claude Code ──hooks──▶ hook/hook.js ──HTTP (localhost only)──▶ Electron app ──▶ island window
```

- `hook/hook.js` forwards Claude Code hook events (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Notification`, `Stop`, `SubagentStop`, `SessionEnd`) to the app on `127.0.0.1:47777`.
- For `PermissionRequest`, the hook waits for your click and returns `allow` or `deny` to Claude Code.
- Now playing comes from `src/media.ps1`, which reads the Windows system media session.
- Nothing leaves your machine.

**Safe by default:** if the app isn't running, if you choose *Answer in terminal*, or if you don't answer within ~280 s, the hook does nothing and Claude Code shows its normal terminal prompt.

## Configuration

| Setting | How |
| --- | --- |
| Port | Set `CODE_ISLAND_PORT` for both the app and Claude Code (default `47777`) |
| Remove hooks | `npm run hooks:uninstall` |

## Contributing

Issues and PRs are welcome. Ideas: calendar events, weather, multi-monitor placement, macOS/Linux support.

## License

[MIT](LICENSE)

---

Code Island is an independent project and is not affiliated with or endorsed by Anthropic.

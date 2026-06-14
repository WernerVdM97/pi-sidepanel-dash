# pi-sidepanel-dash

> 🤖 This code is an AI-generated proof-of-concept. Use at your own risk.

Session dashboard tab for [pi-sidepanel](https://github.com/WernerVdM97/pi-sidepanel). Merges the standalone `/context` and `/dash` commands into a single sidepanel tab showing goal, session metadata, context budget breakdown, top tool definitions, and reply-token totals.

## Install

Place the package where pi discovers extensions (alongside `pi-sidepanel` and the other tab plugins), then enable it like any other `pi-package`. No build or `npm install` step — it runs as TypeScript under pi.

## Sections

| Section | Shows |
|---------|-------|
| 🎯 Goal | Latest user prompt/objective |
| 🧠 Session | Model, turn count, thinking level |
| 📊 Context | Used / window tokens with percentage bar |
| Breakdown | System prompt, tool definitions, conversation — each with %; fetched skills listed as a sub-list under conversation |
| Top Tools | Up to 10 largest tool definitions by token cost, with active/inactive markers |
| 💬 Replied | Reply (assistant output) token totals |

## Keybindings

| Key | Action |
|-----|--------|
| ctrl+t | Toggle blocks |
| shift+tab | Cycle thinking level |
| ctrl+p | Switch model |
| ctrl+n | New session |
| ctrl+o | Toggle tools |

Tab switching, scroll, and close are handled by the pi-sidepanel framework (Tab / Shift+Tab / 1-9 / F2 / F3).

## License

MIT

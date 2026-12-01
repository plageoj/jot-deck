# Jot Deck

[![Version](https://img.shields.io/github/package-json/v/plageoj/jot-deck?filename=packages%2Fapp%2Fpackage.json)](https://github.com/plageoj/jot-deck/releases)
[![Release (Preview)](https://github.com/plageoj/jot-deck/actions/workflows/release-preview.yml/badge.svg?branch=main)](https://github.com/plageoj/jot-deck/actions/workflows/release-preview.yml)
[![Release (Production)](https://github.com/plageoj/jot-deck/actions/workflows/release-production.yml/badge.svg)](https://github.com/plageoj/jot-deck/actions/workflows/release-production.yml)

[![Tests](https://github.com/plageoj/jot-deck/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/plageoj/jot-deck/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/plageoj/jot-deck/branch/main/graph/badge.svg)](https://codecov.io/gh/plageoj/jot-deck)
[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=plageoj_jot-deck&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=plageoj_jot-deck)
[![Coverage](https://sonarcloud.io/api/project_badges/measure?project=plageoj_jot-deck&metric=coverage)](https://sonarcloud.io/summary/new_code?id=plageoj_jot-deck)

[![License: AGPL-3.0](https://img.shields.io/github/license/plageoj/jot-deck)](LICENSE)

**Jot Down. Shape Up.**

Jot Deck is a keyboard-driven, local-first note app. Capture ideas as flat, tweet-sized cards in TweetDeck-style columns — no hierarchy, no lag, no mouse. Then hand the whole deck to your own AI agent over MCP.

![Jot Deck showing a Writing deck with Inbox, Research and Drafts columns of short cards](packages/web/public/app-screenshot.png)

**[Try it in your browser](https://app.jot-deck.com)** (nothing is saved) · **[Download](#installation)** · **[jot-deck.com](https://jot-deck.com)**

## Features

- **Opens in a blink** — about half a second to your board. No splash screen, no sync spinner, and it stays fast with tens of thousands of cards.
- **Cards, not documents** — think in ~140-character fragments, not paragraphs.
- **Keyboard only** — Vim + Twitter-style keybindings (`hjkl`, `o`, `i`, `dd`, `yy`/`p`, …). Press `?` in the app for the full sheet, and rebind anything in Settings.
- **Open to your agent** — a bundled MCP server lets the AI agent you already use (Claude Desktop, Claude Code, any MCP client) search, read and write your decks. Columns marked private stay invisible.
- **Local-first, always** — SQLite on your disk. No account, no cloud, no telemetry.
- **Reporters** *(in development)* — stream live input such as meeting transcripts, webhooks and agent logs into columns as short cards.

## Installation

Download the installer for your OS from [GitHub Releases](https://github.com/plageoj/jot-deck/releases).

| OS | Formats |
|:---|:---|
| Windows | `.exe` installer / `.msi` (Windows 10 and 11, 64-bit) |
| macOS | `.dmg` (universal: Apple Silicon and Intel) |
| Linux | `.AppImage` / `.deb` (x86_64) |

Once installed, the app notifies you on launch when a new version is available. Accept it, and the update is downloaded and applied on restart.

### Preview channel

Jot Deck is currently distributed through the [Preview channel](https://github.com/plageoj/jot-deck/releases/tag/preview), which is rebuilt from every merge to `main`. Preview installs as a **separate app** from Production (its own identifier and data directory), so you can try new features without touching your Production data. Data is not migrated between the two channels; copy it by hand if you need to.

### Code signing

Builds are not code-signed yet. Windows SmartScreen and macOS Gatekeeper will warn you on first launch; choose to run the app anyway.

## Connecting an AI agent (MCP)

Jot Deck runs no AI of its own. It ships an MCP server (`jot-deck-mcp`) as a sidecar, so any MCP-capable client can work directly on your decks — no API keys, no second bill.

1. In the app, open the Deck switcher (`Ctrl+P`) and choose **Copy MCP server config**.
2. Paste the snippet into your client's `mcpServers` config.

```json
{
  "mcpServers": {
    "jot-deck": {
      "command": "/path/to/jot-deck-mcp"
    }
  }
}
```

The copied snippet already contains the real path. By default the agent can reach every deck; limit it with `JOT_DECK_DECK_ID` (comma-separated deck ids) and restrict writes with `JOT_DECK_DENY` or `JOT_DECK_WRITE_COLUMNS`. See [docs/008-mcp-server.md](docs/008-mcp-server.md) for the tools and all options.

## Tech stack

| Layer | Technology |
|:---|:---|
| App shell | Tauri v2 |
| Backend | Rust |
| Frontend | Svelte 5 + TypeScript |
| Database | SQLite (FTS5) |
| Editor | CodeMirror 6 (optional Vim mode) |
| Agent bridge | MCP over stdio (bundled sidecar) |

## Development

Requires Node.js with pnpm and a Rust toolchain (plus the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS).

```bash
pnpm install                     # Install dependencies
pnpm tauri dev                   # Run the desktop app
pnpm dev                         # Run only the frontend in a browser (WASM SQLite, nothing persisted)
pnpm tauri build                 # Build the desktop app

pnpm --filter app check          # Type check
pnpm --filter app test:run       # Frontend unit tests
pnpm --filter app test:e2e       # Playwright E2E tests
cargo test -p jot-deck-core -p jot-deck-mcp -p jot-deck-reporter-host  # Rust tests
```

### Repository layout

| Path | Contents |
|:---|:---|
| `packages/app/` | Tauri app (SvelteKit frontend + Rust bridge) |
| `packages/web/` | Landing page ([jot-deck.com](https://jot-deck.com), Astro) |
| `crates/core/` | Core library: SQLite/FTS5 database, models, repositories |
| `crates/mcp/` | stdio MCP server |
| `crates/reporter-host/` | Reporter host (JSON-RPC dispatch for Reporters) |

## Documentation

Design documents live in [`docs/`](docs/) (written in Japanese).

- [Core specification](docs/000-spec.md)
- [Keybindings](docs/001-keybindings.md)
- [Data structure](docs/002-data-structure.md)
- [Roadmap](docs/003-roadmap.md)
- [E2E testing](docs/004-e2e-testing.md)
- [Release process](docs/005-release.md)
- [Tutorial](docs/006-tutorial.md)
- [Reporter protocol](docs/007-reporter-protocol.md)
- [MCP server](docs/008-mcp-server.md)
- [Web demo](docs/009-web-demo.md)

## License

[AGPL-3.0](LICENSE)

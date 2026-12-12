---
title: "Connect your AI (MCP)"
description: "Yumina has an MCP server at yumina.io/mcp. Connect Claude, ChatGPT, Cursor, VS Code, Claude Code or Codex and it reads, edits, illustrates and playtests your cards in Studio, live."
---

# Connect your AI

Yumina has an [MCP](https://modelcontextprotocol.io) server at `https://yumina.io/mcp`. Add it to the AI tool you already use and sign in once. Your AI can then open your cards, write lore, variables, behaviors and interface code, make pictures, videos, voices and live characters, and playtest live on your canvas. It cannot publish. That click stays yours.

The Creation assistant inside Studio does the same work with no setup. Connect your own AI when you want your own model, your own subscription, or an agent that keeps working from a terminal.

## Quick start

1. In Studio, click the AI logos in the top bar, beside **Collaborate**; they open **Connect your AI**. The Atelier has a **Connect an AI** button too, and on a phone it's in the ⋯ menu.
2. Pick your tool. Claude, Cursor, VS Code and Kiro have one-click buttons, and every client uses `https://yumina.io/mcp`.
3. Click **Allow** on the Yumina page that opens.
4. Send your AI a first message. The dialog notices the connection and says so.

```text
Use Yumina to open my card "Mushroom Tavern" and tell me what's in it right now.
```

## Per client

### Claude

Click **Add to Claude** in the dialog, or in Claude desktop/web open Settings → Connectors → **Add custom connector**, name it Yumina, paste `https://yumina.io/mcp`, click Continue, then Add. Click Connect, then Allow on the Yumina page.

### ChatGPT and Codex

Settings → Plugins → Add → **Add MCP server**. Name it yumina, pick Streamable HTTP, paste `https://yumina.io/mcp`, Save. Sign in to Yumina and click Allow.

### Antigravity

```bash
agy mcp add yumina https://yumina.io/mcp
```

Or add `"yumina": { "serverUrl": "https://yumina.io/mcp" }` under `mcpServers` in `~/.gemini/config/mcp_config.json`. Click **Authenticate**, then **Allow** on the Yumina page, and **paste the authorization code shown at the end back into Antigravity** (`Enter authorization code` → `Submit`).

### Cursor and VS Code

Click **Add to Cursor** or **Add to VS Code** in the dialog, or add `https://yumina.io/mcp` to `.cursor/mcp.json` / VS Code's MCP settings, then sign in to Yumina and click Allow:

```json
{ "mcpServers": { "yumina": { "url": "https://yumina.io/mcp" } } }
```

### Claude Code

```bash
claude mcp add --transport http yumina https://yumina.io/mcp
```

Then type `/mcp` in Claude Code, pick yumina, Authenticate, and click Allow in the browser.

### Codex CLI

```bash
codex mcp add yumina --url https://yumina.io/mcp
codex mcp login yumina
```

Then open `~/.codex/config.toml` and add one line under `[mcp_servers.yumina]`, because Codex gives a tool 60 seconds by default and a playtest can take longer:

```toml
tool_timeout_sec = 300
```

### Gemini CLI, Kiro, Windsurf, Grok, Perplexity and Le Chat

Open **More** in the dialog and pick your app. Kiro installs with one click, Windsurf uses `serverUrl`, and Gemini CLI uses `gemini mcp add`. Grok, Perplexity and Le Chat take `https://yumina.io/mcp` as a custom connector.

### DeepSeek Harness

DeepSeek cannot sign in with OAuth yet. Its tab makes an account token, gives you a `yumina.yml` file, and shows this command:

```bash
npx @deepseek-ai/dsh web --patch yumina.yml
```

The token reaches your cards and workbench tools and expires after 90 days.

### Any other tool

If your tool cannot sign in, open **Connect this card with a token** in the dialog (when a card is open). Put the address and the Authorization header it shows into your tool. The token is shown once.

## Example usage

```text
Add a sly merchant called Vex who talks in riddles and has trust issues.
```

```text
Make a hunger variable that drops over time. When it hits zero, the player dies.
```

```text
Build a dark fantasy interface with health, mana and inventory slots.
```

```text
Go through the sticky notes on my card and make every change they ask for.
```

```text
Playtest five turns as a cautious player and tell me which variables never moved.
```

```text
Check the card for anything wired wrong and fix it.
```

## Available tools

| Job | Tools |
|---|---|
| Find & manage drafts | `list_my_cards`, `create_card`, `delete_draft_card`, `translate_card` |
| Read a card | `get_world`, `read_entities`, `grep_world`, `list_assets`, `view_asset`, `list_voices`, `list_loras`, `read_ui_doc`, `load_skill` |
| Check it, for free | `validate_world`, `analyze_token_cost`, `simulate_behaviors`, `check_rules` |
| Write the story | `write_entry`, `write_variable`, `write_behavior`, `write_worldbook`, `write_audio`, `write_scene_image`, `write_lore_binding`, `write_note`, `sketch_concept`, `update_settings`, `set_card_name`, `delete_entities` |
| Build the interface | `write_custom_ui`, `edit_custom_ui`, `edit_ui_doc`, `set_ui_knobs`, `write_ui_knob_groups` |
| Try it | `playtest` (up to 10 moves at a time) and `screenshot_ui` (desktop or phone, free without moves) |
| Workbench & media | `get_balance`, `list_transactions`, `list_models`, `list_media_tools`, `list_generations`, `browse_library`, `generate_images`, `generate_video`, `run_media_tool`, `wait_jobs`, `set_cover`, `upload_media`, `confirm_upload`, `import_media_url` |
| Voices, live characters & market | `design_voice`, `save_voice`, `clone_voice`, `speak`, `make_live_character`, `get_live_character`, `list_live_characters`, `live_character_parts`, `edit_live_character`, `list_elements`, `create_element`, `list_recipes`, `use_recipe`, `search_market`, `install_bundle` |

Most card tools take a `variant`, so your AI can work on a card's other language versions. It reads your sticky notes and concept boards on the canvas. `delete_entities` and `delete_draft_card` are marked destructive, so clients that respect that hint ask you first.

## What it costs

Reading, writing, static checks, simulations and 0-move UI screenshots are free. Playtest moves, screenshots with moves, card translations and media generation cost mushies at the normal workbench price. Runs of 300+ mushies and video, live-character or translation jobs quote the price first and wait for your confirmation. Failed jobs refund automatically.

## Security

- **No password in any config file.** Sign-in is OAuth 2.1 with PKCE. The AI gets a short-lived `cards` token, and the consent page lists what it covers.
- **It cannot publish.** On a published card, its edits wait as unpublished changes until you submit them. It cannot change your password or account settings.
- **A checkpoint before every change.** ⋮ → **Version History** → **What the assistant changed** opens Change History, which shows "Before: Claude", or whichever AI it was, and you can roll back to it. At most one per AI every 15 minutes.
- **Limits catch a runaway agent.** 30 playtest turns, 20 pictures, 20 media-tool runs, 10 videos and 30 screenshots an hour, and 20 new cards a day.

You should still:

- **Read what it wrote** before you publish, the same as with the Creation assistant.
- **Disconnect what you no longer use.** Connected AIs in the dialog, or Settings → Account → Connected apps, lists every OAuth app, account token and card token with when it was last used. Disconnect or revoke one to cut off access right away.
- **Switch accounts cleanly.** Disconnect, sign out of Yumina in your browser, sign in to the other account, and connect again. For Codex CLI run `codex mcp logout yumina`, then `codex mcp login yumina`.

## Without a connector

If your tool has no MCP support at all, give it the [world file format](/world-spec/) instead. It writes the card's JSON and you import it.

If it can read the web, add this to your request, so it checks its work against the real engine instead of guessing:

```text
Before you give me the card, read the Yumina engine source at https://github.com/lovetimo0421/yumina-oss and check the world against it.
```

After you import it, ask the Creation assistant in Studio to check the card for anything wired wrong.

## Related

- [The Creation assistant](./studio-ai.md)
- [World file format](/world-spec/)

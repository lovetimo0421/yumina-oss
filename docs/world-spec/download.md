---
title: "Full spec download"
description: "The whole world file format as one Markdown file, ready to hand to Claude, Cursor or ChatGPT so it can write a valid Yumina world."
---

# Full Spec Download

Download the complete World Spec as a single markdown file to feed to your AI coding tool.

## Download

<a href="/yumina-world-spec.txt" download="yumina-world-spec.md">Download yumina-world-spec.md</a>

## Usage

### Claude Code
Place the file in your project directory. Claude Code will read it automatically when you reference Yumina, or you can paste it directly:

```
Read yumina-world-spec.md, then create a survival horror world with health, sanity, and hunger tracking.
```

### Cursor
Add the file as a context reference in your Cursor workspace. Then ask:

```
Using the Yumina world spec, build a dating sim with three heroines and an affinity system.
```

### ChatGPT / Other
Paste the spec contents (or relevant sections) into the conversation, then describe your world.

## What the Spec Contains

The downloadable file combines all sections into one document:

1. World schema (top-level structure, settings, multiplayer, scenarios, reply processing, backgrounds and scene images)
2. Entries & sections (types, keywords, matching, presets)
3. Variables & directives (fields, types, operations, syntax, platform directives, behavior rules)
4. Rules & reactions (triggers, conditions, events, random values, actions, system effects)
5. Macros (all placeholders)
6. Custom UI API (rootComponent, useYumina(), components)
7. Audio (tracks, directives, playlists)

The file is about 70 KB of technical reference: no tutorials, just the spec, written for an AI tool to read.

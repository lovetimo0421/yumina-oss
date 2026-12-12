---
title: "AI NPCs in Godot 4 with GDScript"
description: "Add an AI NPC to a Godot 4 game in plain GDScript: copy addons/yumina, sign the player in, run a character turn and keep its memory with the save."
---

# Godot (GDScript)

This page shows how to add a Yumina character to a Godot 4 game in GDScript: sign the player in, run a turn, apply an action and keep the memory with the save. Godot .NET projects can use the [C# SDK](./dotnet) instead.

## Install

Copy `addons/yumina` into your project. It is plain GDScript for Godot 4, with no plugin to enable and no C#. The add-on is not on the Asset Library yet. Until it is, write to support@yumina.io for the folder.

## Sign in and talk

```gdscript
var yumina := Yumina.new()
yumina.client_id = "ym_…"
yumina.language = "en"
add_child(yumina)

if not yumina.is_signed_in():
    var link := await yumina.start_qr_sign_in()        # or: await yumina.sign_in_with_browser()
    draw_qr(link.qr.rows)                               # rows[r][c] == "1" is a dark square
    code_label.text = "%s  %s" % [link.verification_uri, link.user_code]
    await yumina.wait_qr_sign_in(link)

var mira := yumina.character("mira", Yumina.card_hub(card_id))   # or Yumina.card_inline(card)
var turn := await mira.say("Morning! Anything warm?", {
    "inputs": {"hearts": 3, "weather": "foggy"},
    "period": "spring-3",
    "on_text": func(line): bubble.text = line,          # streams, clean
})
if turn.has("error"):
    push_warning(turn.error.message)
elif turn.action and turn.action.status == "accepted" and turn.action.id == "give_item":
    var ok := inventory.add(turn.action.params.item)
    mira.report(turn, ok, "the player got it" if ok else "backpack full")
```

`turn.choices` holds three replies in the player's voice. Call `mira.end_conversation()` when the player walks away.

## Save and load

Store `yumina.memory_head` in your save, or connect the `memory_changed` signal. Call `yumina.load_memory(head)` when a save is loaded.

## Errors and the stored sign-in

Calls return `{"error": {"message", "code"}}` in place of raising. The codes are in the [HTTP reference](./http#errors).

The add-on keeps the refresh token in `user://yumina_account.cfg`, encrypted with this machine's id.

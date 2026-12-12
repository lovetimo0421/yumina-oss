---
name: play-settings
description: The Settings button every card interface needs, and creator-designed settings pages. Use when building or rebuilding a card's interface, navigation, game menu or fullscreen composer, or when the creator asks for a model shortcut or a custom settings page.
---

# Player settings

When creating a card frontend or rebuilding its navigation, add or reuse one Settings button directly on the gameplay screen. One press opens the shared panel. Do not build an intermediate menu for platform controls. Keep card-specific actions such as Case notes independently reachable. Never inject a floating Settings button. During unrelated edits preserve the existing navigation and shortcuts. Keep Memory and Model inside Settings unless the creator requests a separate shortcut. A themed button still opens the shared panel unless the creator explicitly requests a custom page or selects one in Studio.

**Visual document.** For a new interface use `edit_ui_doc` with `{"op":"set_play_settings","mode":"shared"}` and give the button the `open-play-settings` action. Mode `custom` (an existing page id or a new starter) only on an explicit request or the creator choosing Custom page in Studio. Preserve the saved choice during unrelated edits.

**Handwritten TSX.** The button calls `api.openPlaySettings()` for the shared panel, or `api.openCardSettings()` for a creator-selected custom page. Keep it reachable on phone and desktop.

```tsx
export default function SettingsButton() {
  const api = useYumina();
  return <button type="button" data-yumina-settings-button="" disabled={!api.capabilities?.canUseSessionApis || api.readOnly}
    onClick={() => api.openPlaySettings()}>Settings</button>;
}
```

**Explicitly requested custom page.** A creator may design the entire page in their own style. To open a handwritten page from the card’s own button, listen for `yumina:open-card-settings` on `window`, call `event.preventDefault()`, then show the page. Register the listener in a React effect and remove it on unmount. Keep the underlying scene mounted. The starter reads `api.playSettings`, the current session’s ordered list of `{id,label}`. Use the live list for labels and availability. Each row can call `api.openPlaySetting(id)`. Every Change model button calls `api.openModelPicker()`, including a themed button. Let Yumina handle the picker, provider, pricing, favorites and eligibility. For a fully handwritten settings page, keep an **All Play settings** button wired to `api.openPlaySettings()`. In a designated visual page this link and Close are supplied by the platform.

```tsx
export default function CardSettings() {
  const api = useYumina();
  const sizes = ["small", "default", "large", "x-large", "xx-large"] as const;
  const size = sizes.indexOf(api.playFontSize ?? "default");
  return <fieldset disabled={!api.capabilities?.canUseSessionApis || api.readOnly}>
    <legend>Reading room</legend>
    <button type="button" onClick={() => api.openModelPicker()}>
      Storyteller · {api.selectedModel}
    </button>
    <button type="button" aria-label="Smaller text" disabled={size <= 0}
      onClick={() => api.setWorldFontSize(sizes[size - 1]!)}>A−</button>
    <button type="button" aria-label="Larger text" disabled={size >= sizes.length - 1}
      onClick={() => api.setWorldFontSize(sizes[size + 1]!)}>A+</button>
    <button type="button" onClick={() => api.openPlaySettings()}>All Play settings</button>
  </fieldset>;
}
```

The shared panel already holds every platform setting (model, memory, persona, reading, sound, voice and the rest); a custom page links to it rather than copying it. Player preferences go through the SDK; card-specific choices such as difficulty are card variables. Opening the page must not change a preference.

Check the button on the starting screen and during play with `screenshot_ui` (press it, look at what opens). The model picker cannot open there and `playtest` only types, so ask the creator to try Change model once with an unsent draft. Canvas previews show the layout with session actions disabled.

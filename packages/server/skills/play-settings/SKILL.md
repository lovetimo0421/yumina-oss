---
name: play-settings
description: Include shared or creator-designed Play settings when building a card interface, game menu or fullscreen composer.
---

# Player settings

When creating a card frontend or rebuilding its navigation, add or reuse one Settings button directly on the gameplay screen. One press opens the shared panel. Do not build an intermediate menu for platform controls. Keep card-specific actions such as Case notes independently reachable. Never inject a floating Settings button. During unrelated edits preserve the existing navigation and shortcuts. Keep Memory and Model inside Settings unless the creator requests a separate shortcut. A themed button still opens the shared panel unless the creator explicitly requests a custom page or selects one in Studio.

**Visual document.** For a new interface use `edit_ui_doc` with `{"op":"set_play_settings","mode":"shared"}`. Create or reuse a button directly on the gameplay screen and give it the `open-play-settings` action. An explicit request for a custom page, or the creator choosing Custom page in Studio, permits mode `custom` with an existing page ID or a new starter. Preserve the creator’s saved choice during unrelated edits.

**Handwritten TSX.** Put an accessible Settings button in the card’s own navigation. For the shared panel, call `api.openPlaySettings()` from its click handler. For a creator-selected custom page, call `api.openCardSettings()` instead. Keep the entry reachable on phone and desktop.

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

The catalog includes model, thinking and streaming, write-for-me model when offered, prompts, persona, memory, sessions and branches, reading, music and effects, account settings, and the available voice, illustration, scene-video, Lore Shift and installed extension controls. Read and write player preferences through the SDK. Store card-specific choices such as difficulty in the card. Opening the page must not change a preference.

Check the entry on the starting screen and during play. In a live playtest open and dismiss the model picker with an unsent draft. Canvas previews show the layout with session actions disabled.

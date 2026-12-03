// A basic eye for pictures, for every AI of ours that writes an image prompt (the Studio assistant, the MCP tools,
// outside AIs' generate_image, the workbench's prompt rewrite). Learned on the 动态卡面 promo (Jason 2026-11-29/30:
// "过于经典ai画风", "学学civitai里的那些真的美的ai图片"), and meant as taste, not a template (Jason 11/30: "不能定死，
// 要合理自由，只是一个基础的美的学习"): what makes the pictures people keep look made, to draw on where it fits.
// The creator's own words, style and subject always come first; nothing here should make every picture alike.

/** For the models that read English sentences (the workbench's 描述生图 models: GPT Image, Seedream, Nano Banana…). */
export const PROMPT_CRAFT_PROSE =
  "A basic eye for a picture that looks made rather than generic AI art (principles to draw on where they fit, not a template; the creator's own words and style always win, and pictures should not all look alike): " +
  "a subject with a concrete identity and a moment, rather than an anonymous \"beautiful girl\"; " +
  "a deliberate framing; light that has a source and a direction (a contrast of warm and cool light is one strong option among many: soft overcast, harsh noon, candlelight, neon all work when they suit); " +
  "a touch of life where the scene allows it (wind, rain, steam, a glance); some depth between near and far; " +
  "detail spent on what the eye goes to (the face, the hands, the one prop that tells the story) rather than everywhere; a palette with a clear lead. " +
  "Words that add nothing (stunning, ultra-detailed, 8k, masterpiece) and decorative glow or sparkles tend to make it look generic on these models. " +
  "Lettering comes out as fake script, so ask for words only when they are wanted, call wordless signs and papers blank, and say \"no lettering\" when the picture should have none (some models write words on cups and signs on their own). " +
  "For example, \"a fisherman mending nets at dawn, side light catching the knots in his hands\" or \"a girl reading by a rain-streaked café window, the street lights blurred behind her\" " +
  "say more than a list of adjectives.";

/** For the anime base models that read Danbooru tags (SDXL anime, Anima). */
export const PROMPT_CRAFT_TAGS =
  "Tag prompts read best in a usual order: quality tags first (masterpiece, best quality, very aesthetic, absurdres, newest), the rating when it applies, " +
  "then the count (1girl, solo), the framing and angle, the face and hair, the clothing and what is held, the setting, the light, the air (petals, rain, bokeh, depth of field) and the finish. " +
  "Pick the framing, light and atmosphere that suit the request rather than the same ones every time; tag wordless papers and signs as blank.";

/** On the Anima base: the tags, then one plain English sentence about the moment. */
export const PROMPT_CRAFT_ANIMA =
  "On an Anima base, one short English sentence after the tags that describes the moment helps it compose the scene.";

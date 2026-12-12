---
name: tsx-3d
description: Use when a card needs 3D: a place the player walks around in first person (a room, a shop, a flat, a street), 3D models made for the card (furniture, props, people who move), people standing and talking in a scene, or plain three.js (a model on a turntable, a dice tray). Covers loadWorld and its world API, making the models, coordinates and facing, and loadThree.
---

# Skill: 3D in a card (built-in three.js)

Two things are in scope like `useYumina`, both downloaded the first time a card calls them. Never import three, paste it into a card file, or load it from a CDN.

- **`loadWorld(el, options)`** — the default for any place the player walks around in first person: a room, a shop, a library, a flat, a street. It resolves to a `world`: you give it a room shell and light, and fill it with **AI-made 3D models** (furniture, objects, people) generated for this card. It does the rest: lights with visible sources, real shadows, light shafts through windows, bounce light, fog, tone mapping, bloom, grain, collision, walking / running / jumping / crouching, a touch thumbstick on phones, "press E / tap" on things, people who idle, turn to the player and talk, sound, captions and a pause menu.
- **`loadThree()`** — three.js itself (r180): `{ THREE, OrbitControls, PointerLockControls, GLTFLoader, parseGLB }`. Only for 3D that is not a place to walk in (a model on a turntable, a 3D dice tray), or for extras inside a world (`world.THREE`, `world.scene` are there for that).

It is a larger build than a map page: say so, and say it needs a computer or a recent phone.

## From one line to a world

1. **Mood.** Pick `look`: `"gloomy"` (cold, grey, oppressive), `"night"` (lamps against the dark), `"day"`, `"golden"`, `"dusk"`, `"candlelit"`, `"overcast"`, `"noir"`, `"broadcast"` (a clean TV picture: little grain, slightly cool shadows, warm skin; made for `w.shot`). Override any part: `look: { preset: "night", exposure: 1.4, bloom: 1.2 }` (exposure, fog, fogDensity, background, ambient, sky, ground, bounce, bloom, grain, vignette, contrast, saturation, fringe, shadows, highlights). Depth of field: `aperture` (0 = off, the default; about 2 blurs the background behind a face), `focus` (metres, a point `[x, y, z]` or a person, whose head it keeps sharp) and `nearBlur` (0–1, how much nearer things blur). A `w.shot` sets its own focus and aperture.
2. **The room shell at real size.** Metres, y up, floor at 0. A bedroom is about 4×3×5, a shop 7×2.9×6, a hall 14×6.5×10. Windows where light comes from, a door where people come in. Surfaces by name, coloured: `walls: { type: "plaster", color: "#a3a698", wear: 0.7 }`. Counters, shelves and pipes that are part of the building can stay `w.add` pieces.
3. **List the objects the place needs, then make each one as a 3D model** (next section). 8–15 models make a room read as a real place: the 3–5 that define it (the telescreen, the iron bed, the counter's stock pot), then what stands on and around them (a diary, a gin bottle, bowls, stools), then a person.
4. **Light from things that make light,** and two colour temperatures against each other so a world is never one colour: a cold source (daylight or a moon through the window `kelvin: 6500`+, a tube light, a screen's glow, the blue of a night street) against a warm one (a bulb `2700`–`3400`, lanterns, a fire). One dominant, the other a counterpoint the player sees in the same view. Point a `wash` at what the player must make out (the door, the person, the poster).
5. **Air and sound.** `air` for dust in sunlight, rain past the window, steam over a pot; `sound` for what the place sounds like (rain, the street, a hum, a fire), each placed where it comes from.
6. **Play.** `use` / `onUse` on what the player can act on, a `person` for whoever is there, the AI's reply said by that person, `api.setVariable("location", room)` on `enter`.

## Making the models (the main path)

Each object is generated, not picked from a list. For every object:

1. **A reference picture** with the image tool: one object, **straight-on front view** from slightly above, centred, plain light-grey studio background, no other objects, no text. The front view matters: a three-quarter view comes back turned. For a person: full body head to shoes, **A-pose** (arms slightly away from the body), front view.
2. **Picture → 3D model** with the 3D model tool. It shows its price in 蘑菇币 before anything runs, and the creator confirms, as with pictures; never run it without that confirmation, and list the whole set with the total first when you plan several. A furniture-sized prop costs about as much as ten pictures and takes 2–5 minutes; give `detail: "standard"` to each prop when a scene holds more than about eight (`"high"`, the default, is for things looked at up close); small background clutter can use the cheaper, faster, softer option; a person who moves is made with the character tool (`to-3d-character`: a skeleton and up to ten motions in one file, idle and walk among them; about the price of one and a half props, 5 minutes). Run them in parallel.
3. **Place it:** the result is in the card's assets as `"@asset:<id>"`; `w.model({ asset, at, facing, height })`. Give the real height in metres (a desk 0.76, a chair 0.9, a bed 0.55–1.0 with its headboard, a bookshelf 1.9, a bowl 0.1, a person 1.6–1.85) unless the asset already carries it.

If the creator declines the cost or a model fails, `w.add(thing, …)` gives a plain stand-in from the list below; say it is a stand-in.

## Coordinates and facing

- `at: [x, z]` stands a thing on the floor; a `w.model` at a spot over a counter or shelf made with `w.add` lands on it. A model on another model (a diary on a desk model) needs `at: [x, y, z]` with the top's height, since models finish loading in any order. Rooms are centred on their `at` (default `[0, 0]`).
- `facing`: `"north"` (−z), `"south"` (+z), `"east"` (+x), `"west"` (−x), `"northeast"`…, or degrees (0 = south, 90 = east, 180 = north, 270 = west). A chair faces the way you sit; a bookshelf faces with its books; a picture or screen on the east wall faces `"west"`.
- A model whose own front is not its +z comes in turned: add `turn: <degrees>` (−90, 90, 180, or a small angle) until its front faces the way `facing` says.
- Things on a wall: `at` 2–3 cm in front of the wall's inner face (a room 6.4 wide centred at 0 has its east wall at x = 3.2).

## The world API

```js
loadWorld(el, {
  api: api,                       // needed for models, people, pictures and sound files from the card's assets
  look: "night",
  name: "深夜拉面",               // pause menu title; Chinese here makes the controls Chinese
  place: ["深夜拉面 · 一番", "23:40 / 雨"],
  player: { at: [1.6, 1.6], facing: "northwest" },  // also height, speed, run, jump, crouch
}).then(function (w) { /* build, then */ w.start(); });
```

- `w.model({ asset: "@asset:<id>", at, facing, turn, height | width | depth | size | heightM, metal, collide, shadow, use, onUse })` → Promise of the object. Sized in metres and stood on its bottom; furniture-sized models block the player, small ones and ones on a table do not (`collide` overrides). Generators mark wood and cloth as metal; the world makes them matte, so pass `metal: true` for a steel cabinet, a pot, a radiator. Many copies of one asset (five stools) load once.
- `w.person({ model: "@asset:<character .glb>", at, facing, height, name, color, use, onUse })` — someone in the room. A character from the character tool carries its motions inside the file, each named (idle, walk, sit, happy idle, salute…): it idles, walks with its walk motion, turns its head to the player and nods while it speaks; `play("sit")` plays any motion it was made with, `play("idle")` goes back. `clips: ["@asset:…"]` adds motions from other files on the same skeleton. A model without bones breathes and turns its body. `live: "@rig:<id>"` instead of `model` puts a live character (动态立绘) in as a standee lit by the room; live characters are drawn from the waist up, so stand them behind a counter, desk or bar, and give `top` (the top of the hair, metres). Returns `{ say(text), talk(seconds), quiet(), cue(name), mood(m), play(clip), walkTo([x, z], { then }), follow(on), ready }`: `say` shows a caption under the name with the mouth or talk clip moving; `cue` plays a live character's expression (nod, happy, surprised, wave, the creator's own) or a model's clip by name.
- `w.sound(kind, { at, volume, near })` → `{ setVolume, stop, moveTo }`. Kinds, made in code with no files: rain, room (room tone), fire, city (traffic, a far car, now and then a siren), wind, clock, hum (a telescreen or old TV), buzz (a tube light), murmur (a room of people), drip. `at: [x, y, z]` or a thing (`{ at: tv.object }`) makes it come from there and fade with distance (`near`: metres at which it is half as loud); without `at` it is everywhere. `w.sound("@asset:<id>", { at, loop })` plays the card's own audio file the same way. Sound starts on the player's first click, tap or key; the pause menu has a mute (`w.mute(true)`).
- `w.room({ id, at, size: [w, h, d], walls, floor, ceiling, dado: { height, color | material }, trim, beams: { every, size }, open: ["south"], openings: [...] })`
  - openings: `{ wall: "west", kind: "window" | "door" | "opening", at: offset along the wall, width, height, bottom, panes: [cols, rows], blinds: true, curtains: "#6a1e24", door: { opens: true, material } }`. Several rooms side by side make a flat (`open` leaves out the shared wall).
- `w.lamp({ kind, at: [x, y, z], power, color | kelvin, wash: [x, y, z], shadow, cone, flicker, hang })` → `{ set(on), setPower(p) }`. Kinds: pendant, bulb, lantern, candle, chandelier, desk, floor, sconce, tube, fire, glow (light only: put one inside a generated lamp or lantern model). `power`: `"candle"`, `"dim"`, `"lamp"`, `"bright"`, `"flood"` or a number.
- `w.sun({ from: "west", height: 25, kelvin | color, power: 3, shadow, shafts })` — one sun (or moon: `power: 0.6`, `kelvin: 8000`).
- `w.outside({ kind: "night-city" | "city" | "golden" | "dusk" | "sky" | "night", image: "@asset:…", glow, ground })`.
- `w.air({ kind: "dust" | "rain" | "snow" | "steam" | "smoke" | "embers" | "fireflies" | "sparkles", at, size: [w, h, d], count, color })`.
- `w.picture({ at, facing, size: [w, h], image: "@asset:…" | draw | text, frame: false | material, poster: true })` — posters and paintings: make the picture with the image tool.
- `w.screen({ at, facing, size, image | video | draw, fps, style: "crt" | "flat", mono, glow, light, frame: false, use, onUse })` → `{ object, setImage, setVideo, setOn, setGlow }`. Over a generated TV, a `style: "flat"`, `frame: false` screen just in front of its glass makes the glass show a live picture that lights the room.
- `w.interact(object, { label, onUse, range })`, `w.say(text, { who, color, hold })` (`hold: 0` keeps it), `w.place(title, sub)`.
- `w.shot({ from: [x, y, z], at: [x, y, z] | person, fov, focus, aperture, ease, push })` takes the camera from the player for a directed view. It stands at `from` and looks at `at`; a person means their face. `fov` is the lens in degrees (default 35); a phone held upright widens it so the face still fits. `focus` is what stays sharp (default: what it looks at). `aperture` is the background blur (default 1.8 at fov 30 or less, else 0.5). `ease` is seconds to glide there (default 0, a cut). `push` creeps in slowly while the shot holds (default 0.1; 0 holds still). The player cannot walk or look around during a shot. `w.shot(null)` eases back to the player; `w.shot(null, { ease: 0 })` cuts back. `person.say(text, { shot: true })` cuts to a close-up of that person while the line holds, then back to the view before it.
- `w.on("use" | "enter" | "frame" | "ready" | "pause" | "resume", fn)`, `w.moveTo([x, z], facing)`, `w.lookAt([x, y, z])`, `w.freeze(true)`, `w.fade(0..1)`, `w.pause()`, `w.player`, `w.look(preset)`, `w.material(spec)`, `w.start()`, `w.dispose()`.
- `w.add(thing, { at, facing, size, material / color, … })` — plain stand-ins and building parts: table, desk, chair, armchair, sofa, stool, bench, bed, bookshelf, shelf (`items`), counter (`top`, `body`), cabinet, wardrobe, dresser, nightstand, crate, barrel, plant, rug, curtain, banner (`text`, `strips`), sign (`text`, `vertical`, `font`, `neon`), books, bottle, jar, bowl, cup, plate, pot, candle, globe, pillar, beam, radiator, pipe, box, cylinder, sphere.

**Materials** (`walls`, `floor`, `material`, `top`…): a name or `{ type, color, color2, scale, wear, rough, wet, pattern }`: plaster, paint, wallpaper, wood, wood-floor, wood-panel, tatami, concrete, brick, stone, stone-floor, cobblestone, tile (`pattern: "small" | "subway" | "checker"`), marble, metal, iron, brass, gold, copper, silver, fabric, velvet, leather, paper, carpet, lacquer, ceramic, plastic, rubber, grass, dirt, asphalt, sand, snow, glass, frosted-glass, water, emissive; or `{ image: "@asset:<id>", scale: 1 }`.

**Light levels.** candle lights only what touches it; dim is a small lamp or lantern; lamp an ordinary room light; bright a big room; flood a stage light. Too dark: raise `look.exposure` (1.2 → 1.6) or a lamp's power before adding lamps; too flat: lower `look.ambient`. A scene that comes out all one colour (everything orange under lanterns) needs its cold counterpoint, not more of the same light.

## The AI and the world

- The AI cannot see the world. Tell it what the player did (`api.sendMessage("（我走到门口，看着那个看守。）")` in an `onUse`), keep where they are in a variable (`enter` → `api.setVariable("location", id)`), and let the person the player spoke to say the reply (`guard.say(reply)`), or `w.say` for a voice with no body.
- `api.setScene({ room, near: "guard" })` whenever the player moves somewhere new, so the next reply knows where they stand.
- Talking out loud to someone in the world (walk up, press E or tap, speak): start the live call or the open mic from that person's `onUse` (tsx-voice skill).

## Rules that keep it working

- Create the world inside one `React.useEffect(..., [])`; keep it in a ref; `dispose()` it in the cleanup; ignore a late `.then` after cleanup (`stopped` flag, as below).
- The mount div is sized by CSS (`position: fixed; inset: 0` or `height: 100dvh`); the world fills it.
- When `loadWorld` rejects, show the real `error.message`. A model that fails to load is skipped with a console warning; the world still starts.
- Do not add your own pointer lock, key handlers, resize observer, render loop or AudioContext: the world has them. Per-frame code goes in `w.on("frame", …)`.
- Dialogue and cutscenes: `w.shot` on the speaker's face with `fov` 17–27 and `aperture` 1.5–2.5; wide shots of the room `aperture` 0.3–0.8. Do not set a big `look.aperture` while the player walks around: the room goes soft wherever they are not looking. Phones and old devices turn depth of field off by themselves when frames get slow (`w.quality.dof` says whether it is on); the shot itself still plays.
- Models: `.glb`. Past about 150k triangles or 2048 px textures a model is heavy on phones; one file is read up to 32 MB. meshopt compression is read, Draco and KTX2 are not.

A complete card (「1984 公寓，墙上电视屏，一个看守站在门口」), every object a generated model. It runs in the play sandbox as written; reuse its shape:

```tsx
// Generated for this card: front-view pictures → 3D models, the guard with the character tool (its motions are inside the file).
var A = {
  desk: "@asset:<desk>", chair: "@asset:<chair>", diary: "@asset:<diary>", gin: "@asset:<gin bottle>",
  bed: "@asset:<iron bed>", wardrobe: "@asset:<wardrobe>", radiator: "@asset:<radiator>", tv: "@asset:<telescreen set>",
  poster: "@asset:<Big Brother poster picture>",
  guard: "@asset:<guard, character>",
};

export default function Flat1984() {
  var api = useYumina();
  var mount = React.useRef(null);
  var worldRef = React.useRef(null);
  var guardRef = React.useRef(null);
  var speaker = React.useRef("screen");
  var [failed, setFailed] = React.useState("");

  // The AI's reply is said by whoever the player spoke to: the guard (he nods as he speaks) or the telescreen.
  var msgs = api.messages || [];
  var last = null;
  for (var i = msgs.length - 1; i >= 0; i--) { if (msgs[i].role === "assistant") { last = msgs[i]; break; } }
  var said = api.isStreaming ? api.streamingContent || "" : last ? last.content : "";
  React.useEffect(function () {
    if (!worldRef.current || !said) return;
    var hold = api.isStreaming ? 0 : undefined;
    if (speaker.current === "guard" && guardRef.current) guardRef.current.say(said, { hold: hold });
    else worldRef.current.say(said, { who: "电视屏", color: "#d9644a", hold: hold });
  }, [said, api.isStreaming]);

  React.useEffect(function () {
    var stopped = false, world = null;
    loadWorld(mount.current, {
      api: api, look: "gloomy", name: "胜利大厦 6079",
      place: ["胜利大厦", "07:15 / 一号空降场"],
      player: { at: [0.2, 2.6], facing: "north" },
    }).then(function (w) {
      if (stopped) { w.dispose(); return; }
      world = w; worldRef.current = w;

      w.room({
        id: "apartment", size: [6.4, 3.1, 7],
        walls: { type: "plaster", color: "#a3a698", wear: 0.7 },
        floor: { type: "wood-floor", color: "#40362b", wear: 0.6 },
        ceiling: { type: "plaster", color: "#8e9186" },
        dado: { height: 1.15, color: "#5d6e5c" }, trim: { type: "paint", color: "#2f3a33" },
        openings: [
          { wall: "west", kind: "window", at: -0.6, width: 2.6, bottom: 0.9, height: 1.75, blinds: true, panes: [3, 2] },
          { wall: "north", kind: "door", at: 0.7, door: { material: { type: "paint", color: "#2e3530", wear: 0.6 } } },
        ],
      });
      w.outside({ kind: "city", glow: 0.9, ground: "asphalt" });
      // cold daylight through the blinds against a warm bulb
      w.sun({ from: "west", height: 24, color: "#d3e0ea", power: 3.4 });
      w.lamp({ kind: "pendant", at: [0.2, 2.45, 0.3], power: "lamp", kelvin: 3400, wash: [0, 1.4, -3.5] });
      w.lamp({ kind: "bulb", at: [0.7, 2.75, -2.8], power: "dim", kelvin: 4200 });

      w.model({ asset: A.desk, at: [-2.6, -0.6], facing: "east", height: 0.78 });
      w.model({ asset: A.chair, at: [-1.85, -0.45], facing: "west", height: 0.92 });
      w.model({ asset: A.diary, at: [-2.55, 0.78, -0.55], facing: "east", width: 0.34, use: "日记",
        onUse: function () { speaker.current = "screen"; if (!api.isStreaming) api.sendMessage("（我背对着电视屏，翻开日记。）"); } });
      w.model({ asset: A.gin, at: [-2.75, 0.78, -1.05], facing: "east", height: 0.24 });
      w.lamp({ kind: "desk", at: [-2.75, 0.78, -0.05], facing: "east", power: "dim" });
      w.model({ asset: A.bed, at: [2.35, 2.2], facing: "north", height: 0.95 });
      w.model({ asset: A.wardrobe, at: [-2.88, 2.55], facing: "east", height: 1.95 });
      w.model({ asset: A.radiator, at: [-3.1, -2.25], facing: "east", height: 0.62, metal: true });

      // The telescreen: a generated set on a wall bracket, a live picture in its glass.
      w.add("shelf", { at: [2.92, 1.2, -0.4], size: [0.8, 0.04, 0.6], facing: "west" });
      w.model({ asset: A.tv, at: [2.88, -0.4], facing: "west", turn: -12, height: 0.72, metal: true });
      var tv = w.screen({
        at: [2.54, 1.6, -0.4], facing: "west", size: [0.34, 0.27], image: A.poster, mono: true,
        style: "flat", frame: false, glow: 1.6, light: 8, use: "对着电视屏说话",
        onUse: function () { speaker.current = "screen"; if (!api.isStreaming) api.sendMessage("（我站到电视屏前。）"); },
      });
      w.picture({ at: [-1.55, 1.75, -3.48], facing: "south", size: [0.8, 0.8], image: A.poster, poster: true });
      w.add("rug", { at: [0.4, 0.8], size: [2.2, 0.01, 1.5], color: "#4a3a30", color2: "#7a6a50", color3: "#2a2622" });

      var guard = w.person({
        model: A.guard,
        at: [1.45, -2.95], facing: "south", height: 1.82, name: "看守", color: "#c9ced6", use: "跟看守说话",
        onUse: function () {
          speaker.current = "guard";
          if (api.isStreaming) return;
          guard.say("……证件。");
          api.sendMessage("（我走到门口，看着那个看守。）");
        },
      });
      guardRef.current = guard;

      w.sound("room");
      w.sound("city", { at: [-3.6, 1.6, -0.6], near: 3 });
      w.sound("hum", { at: tv.object, near: 1.5 });
      w.air({ kind: "dust", size: [6, 3, 7] });
      w.on("enter", function (room) { api.setVariable("location", room); });
      w.say("房间很冷。电视屏已经开着。门口站着一个人。", { hold: 5 });
      w.start();
    }).catch(function (e) { setFailed(e && e.message ? e.message : String(e)); });
    return function () { stopped = true; if (world) world.dispose(); };
  }, []);

  return (
    <div ref={mount} style={{ position: "fixed", inset: 0, background: "#000" }}>
      {failed ? <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "#ddd", padding: 24 }}>{failed}</div> : null}
    </div>
  );
}
```

To let the player type to the AI as well, put a small input over the bottom of the mount div (`position: absolute`); keys typed into it do not move the player.

## Plain three.js (`loadThree`)

For 3D that is not a walk-in place. Rules that keep it working in the sandbox:
- Build the renderer inside one `React.useEffect` after `loadThree()` resolves; undo everything in its cleanup (stop the loop, remove listeners, dispose geometries, materials and the renderer, remove the canvas). Size it from a CSS-sized wrapper watched with a ResizeObserver. `renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))`; `renderer.setAnimationLoop` for the loop.
- Light levels in this three.js are physical. `HemisphereLight` / `AmbientLight`: about 0.3 is a dim room, 1 ordinary indoor light, 2 to 3 daylight; their colour multiplies in (a dark brown ambient at 0.6 adds almost nothing). `PointLight` / `SpotLight` fall off with distance: 1 to 5 is a candle, 30 to 60 a lamp for a few metres, 100 to 200 a fire that fills a room. `DirectionalLight` 1 to 3 is sun or moon.
- Pictures: `new THREE.TextureLoader().load(api.resolveAssetUrl("@asset:<id>"))`. Models: `var res = await api.fetchAsset("<id>"); var gltf = await kit.parseGLB(res.bytes)`. Never `loader.load(url)`: the sandbox has no fetch, so it never finishes; `parseGLB` also loads the pictures packed inside a .glb.
- Looking around: mouse drag and touch drag must both work; pointer lock is a bonus the browser may refuse (catch its rejection).

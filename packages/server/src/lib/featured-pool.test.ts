import test from "node:test";
import assert from "node:assert/strict";
import { FEATURED_POOL_GAMES, FEATURED_POOL_MULTIPLAYER, FEATURED_POOL_RISING, featuredTabIsOpen, FEATURED_POOL_RULES as RULES, FEATURED_POOL_TABS, featuredLineup, featuredPoolDecisions, featuredTab, featuredTabTakes, type FeaturedPoolOverride } from "@yumina/shared";
import { cautiousRate, computePoolState, dealRows, gameLabelCandidates, newGamesFirst, playedOthers, type GameLabelCandidateRow, type PoolWorldInput } from "./featured-pool.js";

const NOW = new Date("2026-11-24T08:00:00Z");
const world = (id: string, over: Partial<PoolWorldInput> = {}): PoolWorldInput => ({ id, creatorId: `creator-${id}`, groupId: id, tags: [], publishedAt: new Date("2026-01-01T00:00:00Z"), players: 100, stayed: 60, wide: false, isGame: false, ...over });
/** Sixty weak worlds that pull the average down and forty good ones from forty creators, best first. */
const catalogue = (extra: PoolWorldInput[] = []) => [
  ...Array.from({ length: 60 }, (_, i) => world(`weak-${i}`, { stayed: 20 })),
  ...Array.from({ length: 40 }, (_, i) => world(`good-${String(i).padStart(2, "0")}`, { stayed: 90 - i })),
  ...extra,
];
const compute = (inputs: PoolWorldInput[], blocked: string[] = [], previous?: ReturnType<typeof computePoolState>) => computePoolState({ inputs, blocked: new Set(blocked), previous, now: NOW });

test("a near tie goes to the world measured on more players", () => {
  assert.ok(cautiousRate(164, 248) > cautiousRate(27, 38) - 0.02);
  assert.ok(cautiousRate(5, 5) < 0.8);
  assert.equal(cautiousRate(0, 0), 0);
});

test("a world needs 20 players and at least the average stay rate", () => {
  const state = compute(catalogue([
    world("loved-by-few", { players: 19, stayed: 19 }),
    world("just-enough", { players: 20, stayed: 18 }),
    world("popular-but-left", { players: 900, stayed: 200 }),
  ]));
  const all = state.tabs.all!;
  const ids = all.ranked.map(w => w.worldId);
  assert.ok(!ids.includes("loved-by-few"));
  assert.ok(!ids.includes("popular-but-left"));
  assert.ok(ids.includes("just-enough") || all.funnel.good > all.ranked.length);
  assert.ok(ids.every(id => id.startsWith("good-") || id === "just-enough"));
  // Everyone who opened anything sets the line.
  assert.equal(state.average, Math.round(((60 * 20 + (90 + 51) * 20 + 19 + 18 + 200) / (100 * 100 + 19 + 20 + 900)) * 1000) / 1000);
  assert.deepEqual(all.funnel, { published: 103, played: 102, good: 41, kept: 41 });
});

test("a creator can have four worlds in the pool, their best four, and more are held back", () => {
  const prolific = Array.from({ length: 6 }, (_, i) => world(`prolific-${i}`, { creatorId: "prolific", stayed: 99 - i }));
  const all = compute(catalogue(prolific)).tabs.all!;
  assert.deepEqual(all.ranked.slice(0, 4).map(w => w.worldId), ["prolific-0", "prolific-1", "prolific-2", "prolific-3"]);
  assert.equal(all.ranked.filter(w => w.creatorId === "prolific").length, RULES.perCreator);
  assert.deepEqual(all.held.map(h => [h.worldId, h.behind]), [["prolific-4", "prolific-0"], ["prolific-5", "prolific-0"]]);
  assert.deepEqual(all.funnel, { published: 106, played: 106, good: 46, kept: 44 });
  assert.equal(all.ranked.length, RULES.featured + RULES.lineShown);
  assert.deepEqual(all.ranked.map(w => w.score), [...all.ranked.map(w => w.score)].sort((a, b) => b - a));
});

test("across every tab together the pool proposes a creator's best five worlds, and no more", () => {
  // Nine good worlds from one studio, spread over three tabs, best first.
  const tagsFor = (i: number) => i % 3 === 0 ? ["动漫"] : i % 3 === 1 ? ["游戏"] : ["角色卡"];
  const studio = Array.from({ length: 9 }, (_, i) => world(`studio-${i}`, { creatorId: "studio", stayed: 99 - i, tags: tagsFor(i), isGame: i % 3 === 1 }));
  const state = compute(catalogue(studio));
  // Games has no creator limits while there are few games (FEATURED_POOL_GAMES_RULES).
  const limited = (s: typeof state) => Object.entries(s.tabs).filter(([id]) => id !== "games").map(([, tab]) => tab);
  assert.deepEqual(state.tabs.games!.ranked.map(w => w.worldId), ["studio-1", "studio-4", "studio-7"]);
  const proposed = new Set(limited(state).flatMap(tab => tab.ranked.filter(w => w.creatorId === "studio").map(w => w.worldId)));
  // The fifth, studio-4, is a game: All holds it (four a tab) and Games shows it.
  assert.deepEqual([...proposed].sort(), ["studio-0", "studio-1", "studio-2", "studio-3"]);
  // On All the tab limit of four still applies on top, so the fifth is held there too.
  assert.deepEqual(state.tabs.all!.ranked.filter(w => w.creatorId === "studio").map(w => w.worldId), ["studio-0", "studio-1", "studio-2", "studio-3"]);
  assert.deepEqual(state.tabs.anime!.ranked.map(w => w.worldId), ["studio-0", "studio-3"]);
  assert.deepEqual(state.tabs.anime!.held.map(h => [h.worldId, h.behind]), [["studio-6", "studio-0"]]);
  assert.deepEqual(state.tabs.roleplays!.ranked.map(w => w.worldId), ["studio-2"]);
  // Removing one of the five frees its place for the creator's next best.
  const afterRemoval = compute(catalogue(studio), ["studio-1"]);
  assert.deepEqual([...new Set(limited(afterRemoval).flatMap(tab => tab.ranked.filter(w => w.creatorId === "studio").map(w => w.worldId)))].sort(),
    ["studio-0", "studio-2", "studio-3", "studio-4", "studio-5"]);
  // A new world with only Rising's player count still counts as one of the five.
  const fresh = world("studio-new", { creatorId: "studio", players: 12, stayed: 12, publishedAt: new Date(NOW.getTime() - 3 * 86_400_000) });
  const withNew = compute(catalogue([...studio, fresh]));
  const withNewProposed = new Set(limited(withNew).flatMap(tab => tab.ranked.filter(w => w.creatorId === "studio").map(w => w.worldId)));
  assert.ok(withNewProposed.size <= 4, "the game among the five still takes its place, shown on Games");
  assert.equal(withNew.tabs.rising!.ranked.some(w => w.worldId === "studio-new"), withNewProposed.has("studio-new"));
});

test("Rising is the same rule among worlds published in the last 30 days, with a lower player count", () => {
  const day = 86_400_000;
  const fresh = (id: string, over: Partial<PoolWorldInput> = {}) => world(id, { publishedAt: new Date(NOW.getTime() - 5 * day), ...over });
  const state = compute(catalogue([
    fresh("new-and-good", { players: 12, stayed: 10 }),
    fresh("new-and-bigger", { players: 60, stayed: 45 }),
    fresh("new-but-left", { players: 40, stayed: 5 }),
    fresh("new-too-few", { players: 9, stayed: 9 }),
    world("just-too-old", { publishedAt: new Date(NOW.getTime() - 31 * day), players: 60, stayed: 55 }),
  ]));
  const rising = state.tabs.rising!;
  assert.deepEqual(rising.ranked.map(w => w.worldId), ["new-and-bigger", "new-and-good"]);
  assert.deepEqual(rising.funnel, { published: 4, played: 3, good: 2, kept: 2 });
  // The main tab still needs 20 players, so the 12-player world is only in Rising.
  assert.ok(!state.tabs.all!.ranked.some(w => w.worldId === "new-and-good"));
});

test("a blocked world leaves every tab and its creator's next world steps up", () => {
  const inputs = catalogue([world("second", { creatorId: "creator-good-00", stayed: 70, tags: ["动漫"] })]).map(w => w.id === "good-00" ? { ...w, tags: ["动漫"] } : w);
  const blocked = compute(inputs, ["good-00"]);
  for (const tab of Object.values(blocked.tabs)) assert.ok(![...tab.ranked, ...tab.held].some(w => w.worldId === "good-00"));
  assert.ok(blocked.tabs.all!.ranked.some(w => w.worldId === "second"));
  assert.equal(compute(inputs).tabs.anime!.ranked.length, 2, "unblocked, both of the creator's anime worlds are in");
  assert.deepEqual(blocked.tabs.anime!.ranked.map(w => w.worldId), ["second"]);
});

test("tabs take worlds by tag and are held to the same average as the language", () => {
  const anime = Array.from({ length: 12 }, (_, i) => world(`anime-${i}`, { tags: ["动漫"], stayed: i < 8 ? 80 : 10 }));
  const state = compute(catalogue(anime));
  assert.deepEqual(state.tabs.anime!.funnel, { published: 12, played: 12, good: 8, kept: 8 });
  assert.equal(state.tabs.anime!.ranked.length, 8);
  assert.equal(state.tabs.games!.ranked.length, 0);
});

test("Games takes only worlds the AI labelled a game, whatever their tags", () => {
  const state = compute(catalogue([
    // Tagged every way a creator tags a text roleplay, and labelled not a game.
    world("anime-sim", { tags: ["动漫", "模拟器", "游戏"], stayed: 90 }),
    world("sim-only", { tags: ["模拟器", "RPG"], stayed: 85 }),
    // Real games: one tagged Anime (it now shows on both), one with no game tag at all.
    world("anime-game", { tags: ["动漫", "游戏"], stayed: 80, isGame: true }),
    world("untagged-game", { tags: [], stayed: 70, isGame: true }),
  ]));
  assert.deepEqual(state.version, 5);
  assert.deepEqual(state.tabs.games!.ranked.map(w => w.worldId), ["anime-game", "untagged-game"]);
  assert.deepEqual(state.tabs.games!.funnel, { published: 2, played: 2, good: 2, kept: 2 });
  assert.deepEqual(state.tabs.anime!.ranked.map(w => w.worldId), ["anime-sim", "anime-game"]);
  assert.ok(state.tabs.all!.ranked.some(w => w.worldId === "anime-sim"), "All takes every world");
  assert.ok(!("isGame" in state.tabs.games!.ranked[0]!), "the stored pool keeps its shape");
});

test("a world is on Games by its label alone; the other topic tabs still go by tags", () => {
  assert.equal(featuredTabTakes(FEATURED_POOL_GAMES, { tags: ["游戏", "模拟器", "RPG", "Strategy", "联机"] }), false, "unchecked is not a game");
  assert.equal(featuredTabTakes(FEATURED_POOL_GAMES, { tags: ["游戏"], isGame: null }), false);
  assert.equal(featuredTabTakes(FEATURED_POOL_GAMES, { tags: ["游戏"], isGame: false }), false);
  assert.equal(featuredTabTakes(FEATURED_POOL_GAMES, { tags: [], isGame: true }), true);
  assert.equal(featuredTabTakes(FEATURED_POOL_GAMES, { tags: ["动漫"], isGame: true }), true, "no anime exclusion for a real game");
  assert.equal(featuredTabTakes("anime", { tags: ["动漫"], isGame: false }), true);
  assert.equal(featuredTabTakes("roleplays", { tags: ["游戏"], isGame: true }), false);
  assert.deepEqual([...FEATURED_POOL_TABS], ["all", "rising", "anime", "games", "multiplayer", "roleplays", "literature"]);
});

test("Multiplayer takes every world with multiplayer turned on, dealt the way Games is", () => {
  assert.equal(featuredTabTakes(FEATURED_POOL_MULTIPLAYER, { tags: ["联机", "多人", "Multiplayer"] }), false, "a tag does not put a world on the tab");
  assert.equal(featuredTabTakes(FEATURED_POOL_MULTIPLAYER, { tags: [], isMultiplayer: true }), true);
  assert.equal(featuredTabTakes(FEATURED_POOL_GAMES, { tags: [], isMultiplayer: true }), false, "multiplayer alone is not a game");
  assert.ok(featuredTabIsOpen(FEATURED_POOL_MULTIPLAYER) && featuredTabIsOpen(FEATURED_POOL_GAMES) && !featuredTabIsOpen("anime"));
  const rooms = [
    ...Array.from({ length: 6 }, (_, i) => world(`room-${i}`, { creatorId: "prolific", stayed: 95 - i, isMultiplayer: true })),
    world("new-room", { players: 0, stayed: 0, isMultiplayer: true }),
    world("quick-rounds", { players: 30, stayed: 1, isMultiplayer: true, isGame: true }),
  ];
  const solo = world("solo-game", { isGame: true, stayed: 99 });
  const state = compute(catalogue([...rooms, solo]), ["room-5"]);
  const ranked = state.tabs.multiplayer!.ranked;
  assert.deepEqual(new Set(ranked.map(w => w.worldId)), new Set(["room-0", "room-1", "room-2", "room-3", "room-4", "new-room", "quick-rounds"]),
    "no player bar, no stay-rate line, no creator limit; a removed world stays out; a solo game is not on it");
  assert.ok(state.tabs.games!.ranked.some(w => w.worldId === "quick-rounds") && state.tabs.games!.ranked.some(w => w.worldId === "solo-game"), "a multiplayer game is on Games too");
  const { lineup, review, next } = featuredTab({ tab: FEATURED_POOL_MULTIPLAYER, ranked, studioPicks: [], decisions: featuredPoolDecisions([], "en"), lookup: () => undefined });
  assert.equal(lineup.length, 7, "nothing waits for approval");
  assert.deepEqual([review, next], [[], []]);
  // An admin's Never takes one world off this tab only.
  const hidden = featuredTab({ tab: FEATURED_POOL_MULTIPLAYER, ranked, studioPicks: [], lookup: () => undefined,
    decisions: featuredPoolDecisions([{ id: "1", worldId: "room-0", kind: "hide", language: "en", tab: FEATURED_POOL_MULTIPLAYER, createdAt: NOW.toISOString() }], "en") });
  assert.ok(!hidden.lineup.some(entry => entry.worldId === "room-0"));
});

test("Games takes every labelled game, with no player bar, no approval and no creator limit", () => {
  const games = [
    ...Array.from({ length: 6 }, (_, i) => world(`game-${i}`, { creatorId: "prolific", stayed: 95 - i, isGame: true })),
    world("unplayed-game", { players: 0, stayed: 0, isGame: true }),
    world("short-rounds", { players: 30, stayed: 1, isGame: true }),
  ];
  const roleplay = world("simulator-roleplay", { tags: ["模拟器", "游戏"], stayed: 99 });
  const state = compute(catalogue([...games, roleplay]), ["game-5"]);
  const ranked = state.tabs.games!.ranked;
  assert.deepEqual(new Set(ranked.map(w => w.worldId)), new Set(["game-0", "game-1", "game-2", "game-3", "game-4", "unplayed-game", "short-rounds"]), "a removed world stays out");
  const lookup = (id: string) => id === "studio-roleplay" ? { isGame: false } : id === "studio-unchecked" ? {} : undefined;
  const { lineup, review, next } = featuredTab({ tab: FEATURED_POOL_GAMES, ranked, studioPicks: ["studio-roleplay", "studio-unchecked"], decisions: featuredPoolDecisions([], "en"), lookup });
  assert.deepEqual(lineup.map(e => e.worldId).sort(), ["game-0", "game-1", "game-2", "game-3", "game-4", "short-rounds", "studio-unchecked", "unplayed-game"],
    "nothing waits for approval; a hand-pick labelled not a game stays out, an unchecked one stays in");
  assert.deepEqual([review, next], [[], []]);
  // An admin's Always outranks the label.
  const pinned = featuredTab({ tab: FEATURED_POOL_GAMES, ranked, studioPicks: [], lookup,
    decisions: featuredPoolDecisions([{ id: "1", worldId: "studio-roleplay", kind: "pin", language: "all", tab: FEATURED_POOL_GAMES, createdAt: "" }], "en") });
  assert.ok(pinned.lineup.some(e => e.worldId === "studio-roleplay"));
  // The other tabs keep their rules.
  assert.ok(!compute(catalogue(games)).tabs.all!.ranked.some(w => w.worldId === "unplayed-game"));
});

test("two picks of one world take one place", () => {
  const lineup = featuredLineup([], [{ worldId: "pvz-en", groupId: "pvz" }, { worldId: "pvz-zh", groupId: "pvz" }, { worldId: "tank", groupId: "tank" }]);
  assert.deepEqual(lineup.map(e => e.worldId), ["pvz-en", "tank"]);
});

test("Games' first row leads with new games, rows keep their size and nothing repeats", () => {
  const rows = [["a", "b", "c", "d", "e"], ["f", "new-1", "g", "h", "i"], ["j", "k", "new-2", "new-3", "l"]];
  const out = newGamesFirst(rows, new Set(["new-1", "new-2", "new-3"]));
  assert.equal(out[0]!.filter(id => id.startsWith("new")).length, 2);
  assert.deepEqual(out.map(row => row.length), [5, 5, 5]);
  assert.equal(new Set(out.flat()).size, 15);
  assert.deepEqual(rows[0], ["a", "b", "c", "d", "e"], "the input is not changed");
  assert.deepEqual(newGamesFirst(rows, new Set()), rows);
  assert.deepEqual(newGamesFirst([["new-1", "x"]], new Set(["new-1"])), [["new-1", "x"]]);
});

test("the daily compute labels every world without a fresh label, new worlds first, then the most played", () => {
  const at = (iso: string) => new Date(iso);
  const now = at("2026-12-06T08:00:00Z");
  const row = (id: string, over: Partial<GameLabelCandidateRow> = {}): GameLabelCandidateRow => ({ id, groupId: id, lang: "en", players: 100, stayed: 60, publishedAt: at("2026-09-01T00:00:00Z"), changedAt: at("2026-11-01T00:00:00Z"), ...over });
  const rows = [
    row("old-popular", { players: 300 }),
    row("old-quiet", { players: 0, stayed: 0 }),
    row("new-older", { players: 0, publishedAt: at("2026-11-20T00:00:00Z") }),
    row("new-newest", { players: 2, publishedAt: at("2026-12-05T00:00:00Z") }),
    row("fresh-label"),
    row("changed-since", { players: 50, changedAt: at("2026-12-06T01:00:00Z") }),
    row("asked-before-the-question-changed", { players: 40 }),
    row("no-language", { lang: null }),
    row("pair-en", { groupId: "pair", players: 50 }),
    row("pair-ja", { groupId: "pair", lang: "ja", players: 80 }),
  ];
  const labels = new Map([
    ["fresh-label", { checkedAt: at("2026-12-06T02:00:00Z") }],
    ["changed-since", { checkedAt: at("2026-12-06T00:30:00Z") }],
    ["asked-before-the-question-changed", { checkedAt: at("2026-12-04T00:00:00Z") }],
  ]);
  assert.deepEqual(gameLabelCandidates(rows, labels, { now, since: at("2026-12-06T00:00:00Z") }),
    [["new-newest"], ["new-older"], ["old-popular"], ["pair-ja", "pair-en"], ["changed-since"], ["asked-before-the-question-changed"], ["old-quiet"]]);
  assert.deepEqual(gameLabelCandidates([], labels, { now }), []);
});

test("the lineup is every hand-picked world, then the best of the pool, twenty in all", () => {
  const ranked = compute(catalogue()).tabs.all!.ranked;
  const lineup = featuredLineup(ranked, [{ worldId: "unperson", creatorId: "gorgy" }, { worldId: "good-05" }, { worldId: "sibling", creatorId: "creator-good-00" }]);
  assert.equal(lineup.length, RULES.featured);
  assert.deepEqual(lineup.slice(0, 3).map(e => [e.worldId, e.picked]), [["unperson", true], ["good-05", true], ["sibling", true]]);
  assert.equal(lineup[1]!.stats?.stayed, 85, "a picked world that also qualifies keeps its numbers");
  assert.equal(lineup.filter(e => e.worldId === "good-05").length, 1);
  assert.ok(lineup.some(e => e.worldId === "good-00"), "a creator with a hand-picked world can still earn places");
  const four = featuredLineup(ranked, ["a", "b", "c", "d"].map(id => ({ worldId: `pick-${id}`, creatorId: "creator-good-00" })));
  assert.ok(!four.some(e => e.worldId === "good-00"), "but not a fifth: four per creator is the most");
  assert.equal(new Set(lineup.map(e => e.worldId)).size, RULES.featured);
  // A pick stored as another language's copy takes the ranked copy's numbers and its place.
  const copy = featuredLineup(ranked, [{ worldId: "good-02-ja", creatorId: "someone-else", groupId: "good-02" }]);
  assert.deepEqual([copy[0]!.worldId, copy[0]!.picked, copy[0]!.stats?.worldId], ["good-02-ja", true, "good-02"]);
  assert.ok(!copy.slice(1).some(e => e.worldId === "good-02"));
  // More picks than places: every pick still shows.
  const many = Array.from({ length: 23 }, (_, i) => ({ worldId: `pick-${i}` }));
  assert.equal(featuredLineup(ranked, many).length, 23);
  assert.deepEqual(featuredLineup([], [{ worldId: "only" }]), [{ worldId: "only", picked: true }]);
});

test("the pool only proposes: a world it found is featured once an admin approves it", () => {
  const ranked = compute(catalogue()).tabs.all!.ranked;
  const picks = [{ worldId: "unperson" }];
  assert.deepEqual(featuredLineup(ranked, picks, new Set()).map(e => e.worldId), ["unperson"], "nothing approved: only the hand-picked world");
  const some = featuredLineup(ranked, picks, new Set(["good-00", "good-07", "weak-3", "not-in-the-pool"]));
  assert.deepEqual(some.map(e => e.worldId), ["unperson", "good-00", "good-07"], "approval lets a qualifying world in; it cannot add one that does not qualify");
  assert.equal(featuredLineup(ranked, picks).length, RULES.featured, "without the gate: what it would be with everything approved");
});

test("Rising needs no approval: what qualifies is on it, and an admin only takes a world off", () => {
  const ranked = compute(catalogue()).tabs.all!.ranked;
  const override = (kind: FeaturedPoolOverride["kind"], worldId: string, tab = FEATURED_POOL_RISING, language = "en"): FeaturedPoolOverride => ({ id: `${kind}-${worldId}`, worldId, kind, language, tab, createdAt: "" });
  const rising = (overrides: FeaturedPoolOverride[]) => featuredTab({ tab: FEATURED_POOL_RISING, ranked, studioPicks: [], decisions: featuredPoolDecisions(overrides, "en"), lookup: () => undefined });
  const plain = rising([]);
  assert.deepEqual(plain.lineup.map(e => e.worldId), featuredLineup(ranked, []).map(e => e.worldId), "nothing approved, the full lineup anyway");
  assert.equal(plain.review.length, 0, "nothing waits for review");
  const first = plain.lineup[0]!.worldId, second = plain.lineup[1]!.worldId;
  const off = rising([override("hide", first), override("block", second, "all", "all")]);
  assert.ok(!off.lineup.some(e => e.worldId === first || e.worldId === second), "Never on the tab and Block still take a world off");
  assert.equal(featuredTab({ tab: "all", ranked, studioPicks: [], decisions: featuredPoolDecisions([], "en"), lookup: () => undefined }).lineup.length, 0, "other tabs still wait for approval");
});

test("on each tab a world can be Always, Never or left to the pool, and the choice beats the studio", () => {
  const ranked = compute(catalogue()).tabs.all!.ranked;
  const override = (kind: FeaturedPoolOverride["kind"], worldId: string, tab = "all", language = "en"): FeaturedPoolOverride => ({ id: `${kind}-${worldId}-${tab}-${language}`, worldId, kind, language, tab, createdAt: "" });
  const approvals = ["good-00", "good-01", "good-02", "good-03"].map(id => override("approve", id));
  const tab = (overrides: FeaturedPoolOverride[], studioPicks = ["studio-pick"]) => featuredTab({ tab: "all", ranked, studioPicks, decisions: featuredPoolDecisions(overrides, "en"), lookup: () => undefined });
  const ids = (list: { worldId: string }[]) => list.map(entry => entry.worldId);

  const plain = tab(approvals);
  assert.deepEqual(ids(plain.lineup), ["studio-pick", "good-00", "good-01", "good-02", "good-03"]);
  assert.equal(plain.review.length, RULES.featured - 5, "the rest of the would-be twenty wait for review");
  assert.ok(!ids(plain.next).some(id => ids(plain.review).includes(id) || ids(plain.lineup).includes(id)));

  // Always: a world the pool would never pick. Never: one it would. Both only on this tab.
  const chosen = tab([...approvals, override("pin", "weak-1"), override("hide", "good-01"), override("pin", "weak-2", "anime"), override("hide", "good-02", "anime")]);
  assert.deepEqual(ids(chosen.lineup), ["studio-pick", "weak-1", "good-00", "good-02", "good-03"]);
  assert.ok(![...ids(chosen.review), ...ids(chosen.next)].includes("good-01"), "a hidden world is not proposed again");

  // Never or Auto on a studio pick takes it out; Auto leaves it to the pool.
  assert.deepEqual(ids(tab([...approvals, override("hide", "studio-pick")]).lineup), ["good-00", "good-01", "good-02", "good-03"]);
  assert.deepEqual(ids(tab([...approvals, override("auto", "good-01")], ["good-01"]).lineup), ["good-00", "good-01", "good-02", "good-03"]);
  assert.deepEqual(ids(tab([override("auto", "good-01")], ["good-01"]).lineup), [], "left to the pool and not approved yet");

  // Removed beats everything: the studio's pick, an Always and the pool's own choice.
  const removed = tab([...approvals, override("pin", "weak-1"), override("block", "weak-1", "all", "all"), override("block", "studio-pick", "all", "all"), override("block", "good-00", "all", "all")]);
  assert.deepEqual(ids(removed.lineup), ["good-01", "good-02", "good-03"]);
  assert.ok(![...ids(removed.review), ...ids(removed.next)].includes("good-00"));

  // A choice for this language outranks one for every language, and another language's is ignored.
  const decisions = featuredPoolDecisions([override("hide", "x", "all", "en"), override("pin", "x", "all", "all"), override("pin", "y", "all", "zh")], "en");
  assert.deepEqual([decisions.choice("all", "x"), decisions.choice("all", "y"), decisions.pins("all")], ["hide", undefined, []]);
});

test("each compute notes what moved in and out of the best twenty", () => {
  const first = compute(catalogue());
  assert.deepEqual([first.tabs.all!.entered, first.tabs.all!.left], [[], []], "nothing to compare the first time");
  const second = compute(catalogue([world("newcomer", { stayed: 95 })]).map(w => w.id === "good-00" ? { ...w, stayed: 10 } : w), [], first);
  assert.deepEqual(second.tabs.all!.entered, ["newcomer"]);
  assert.deepEqual(second.tabs.all!.left, ["good-00"]);
  assert.deepEqual([second.tabs.anime!.entered, second.tabs.anime!.left], [[], []]);
});

test("rows of five never repeat a world, hold for the day, and lead with wide art", () => {
  const inputs = catalogue().map(w => ["good-03", "good-11", "good-12", "good-17"].includes(w.id) ? { ...w, wide: true } : w);
  const lineup = featuredLineup(compute(inputs).tabs.all!.ranked, [{ worldId: "unperson" }]);
  const rows = dealRows(lineup, { seed: "viewer:2026-11-24" });
  assert.deepEqual(rows.map(row => row.length), [5, 5, 5, 5]);
  assert.equal(new Set(rows.flat()).size, 20);
  assert.ok(rows.flat().includes("unperson"));
  const wide = new Set(lineup.filter(e => e.stats?.wide).map(e => e.worldId));
  for (const row of rows) if (row.some(id => wide.has(id))) assert.ok(wide.has(row[0]!), "a row that has wide art leads with it");
  assert.deepEqual(dealRows(lineup, { seed: "viewer:2026-11-24" }), rows);
  assert.notDeepEqual(dealRows(lineup, { seed: "someone-else:2026-11-24" }), rows);
});

test("a creator's worlds are spread out: never two in one row", () => {
  const studios = ["a", "b", "c"].flatMap(studio => Array.from({ length: 4 }, (_, i) => world(`${studio}-${i}`, { creatorId: `studio-${studio}`, stayed: 99 - i })));
  const lineup = featuredLineup(compute(catalogue(studios)).tabs.all!.ranked, [{ worldId: "pick-1", creatorId: "studio-a" }]);
  assert.equal(lineup.filter(e => e.creatorId === "studio-a").length, 4, "the pick counts toward the creator's four");
  for (const seed of ["one", "two", "three", "four", "five"]) {
    const rows = dealRows(lineup, { seed });
    assert.deepEqual(rows.map(row => row.length), [5, 5, 5, 5]);
    for (const row of rows) {
      const creators = row.map(id => lineup.find(e => e.worldId === id)!.creatorId);
      assert.equal(new Set(creators).size, creators.length, `seed ${seed}: ${row.join(", ")}`);
    }
  }
  // When it cannot be avoided (a lineup of one creator), the rows still fill.
  const solo = featuredLineup([], Array.from({ length: 7 }, (_, i) => ({ worldId: `solo-${i}`, creatorId: "solo" })));
  assert.deepEqual(dealRows(solo, { seed: "v" }).map(row => row.length), [5, 5]);
});

test("worlds the viewer already played are skipped while a full row remains", () => {
  const lineup = featuredLineup(compute(catalogue()).tabs.all!.ranked, []);
  const played = new Set(lineup.slice(0, 8).map(e => e.worldId));
  const rows = dealRows(lineup, { seed: "v", played });
  assert.ok(rows.flat().every(id => !played.has(id)));
  assert.ok(rows.every(row => row.length === 5));
  const nearlyAll = new Set(lineup.slice(0, 17).map(e => e.worldId));
  assert.equal(new Set(dealRows(lineup, { seed: "v", played: nearlyAll }).flat()).size, 20);
});

test("a short last row is topped up, and fewer than five is one short row", () => {
  const ranked = compute(catalogue()).tabs.all!.ranked;
  const rows = dealRows(featuredLineup(ranked.slice(0, 12), []), { seed: "v" });
  assert.deepEqual(rows.map(row => row.length), [5, 5, 5]);
  assert.equal(new Set(rows[2]).size, 5);
  assert.deepEqual(dealRows(featuredLineup(ranked.slice(0, 3), []), { seed: "v" }).map(row => row.length), [3]);
  assert.deepEqual(dealRows([], { seed: "v" }), []);
});

test("a creator's own worlds are not skipped as played, other played worlds are", () => {
  const lineup = [{ worldId: "mine", creatorId: "me" }, { worldId: "theirs", creatorId: "them" }, { worldId: "picked" }];
  assert.deepEqual([...playedOthers(lineup, "me", ["mine", "theirs", "picked"])].sort(), ["picked", "theirs"]);
  assert.deepEqual([...playedOthers(lineup, "them", ["mine"])], ["mine"]);
});

test("a newcomer opens on five of the ten best, the same five for every newcomer that day", () => {
  const lineup = Array.from({ length: 20 }, (_, i) => ({ worldId: `w${i}`, picked: false, creatorId: `c${i}`,
    stats: { worldId: `w${i}`, creatorId: `c${i}`, groupId: `w${i}`, players: 100, stayed: 50, wide: false, score: 0.9 - i * 0.02 } }));
  const a = dealRows(lineup, { seed: "alice:all:2026-11-25", bestFirst: "all:2026-11-25" });
  const b = dealRows(lineup, { seed: "bob:all:2026-11-25", bestFirst: "all:2026-11-25" });
  assert.deepEqual(a[0], b[0]);
  assert.equal(a[0]!.length, 5);
  const topTen = new Set(lineup.slice(0, 10).map(entry => entry.worldId));
  assert.ok(a[0]!.every(id => topTen.has(id)));
  // Nothing is lost or repeated: Refresh still walks every world.
  assert.deepEqual(a.flat().sort(), lineup.map(entry => entry.worldId).sort());
  // The five rotate among the ten from day to day.
  const days = new Set(Array.from({ length: 7 }, (_, d) => dealRows(lineup, { seed: "x", bestFirst: `all:2026-11-${10 + d}` })[0]!.slice().sort().join()));
  assert.ok(days.size > 1);
  // Without it, the first row is the viewer's own shuffle.
  assert.notDeepEqual(dealRows(lineup, { seed: "alice:all:2026-11-25" })[0], undefined);
});

test("the day's best five keep one world per creator when they can, and a short last row is topped up", () => {
  const lineup = Array.from({ length: 8 }, (_, i) => ({ worldId: `w${i}`, picked: false, creatorId: i < 3 ? "big" : `c${i}`,
    stats: { worldId: `w${i}`, creatorId: i < 3 ? "big" : `c${i}`, groupId: `w${i}`, players: 100, stayed: 50, wide: false, score: 0.9 - i * 0.02 } }));
  const rows = dealRows(lineup, { seed: "v", bestFirst: "all:2026-11-25" });
  assert.equal(rows[0]!.filter(id => ["w0", "w1", "w2"].includes(id)).length, 1);
  assert.deepEqual(rows.map(row => row.length), [5, 5]);
  assert.equal(new Set(rows.flat()).size, 8);
});


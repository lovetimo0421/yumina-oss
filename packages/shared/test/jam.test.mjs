import test from "node:test";
import assert from "node:assert/strict";
import { YUMINA_JAM_2026 as R, jamStage, jamStageEndsAt, jamVoteWeight, jamVoteRefusal, jamEntryRefusal, rankJam, jamHiddenGem, jamIsNewWorld, shiftJam, jamLanesOf, jamPlacesPaid, jamPrizeAt, jamCash, jamPrizeCounts, JAM_LANES, JAM_GENRES, jamResults, jamGenreFromTags, jamIsMultiplayer, jamPostWins, jamPackWins, jamEntryLanes, jamSpecialRefusal, JAM_SPECIAL_CHOICES, jamInviteWins, jamValue, JAM_ACTIVE_FRIEND, qualifiesReferral, jamInviteWeeks, jamInviteWeekAt, jamMidnight, JAM_TIME_ZONE, jamInviteWeekPay, jamInviteFinalPay, jamInviteTicketEstimate } from "../dist/index.js";

const at = (iso) => new Date(iso);
const entry = (entryId, creatorId, category, votes, players = 40, day = 1) => ({ entryId, creatorId, category, votes, players, enteredAt: at(`2026-12-${String(day).padStart(2, "0")}T00:00:00Z`) });

test("the stage follows the dates, each a midnight UTC", () => {
  assert.equal(jamStage(R, at("2026-12-01T00:00:00Z")), "warmup");
  assert.equal(jamStage(R, at("2026-12-14T23:59:59Z")), "warmup");
  assert.equal(jamStage(R, at("2026-12-15T00:00:00Z")), "build");
  assert.equal(jamStage(R, at("2027-02-14T23:59:59Z")), "build");
  assert.equal(jamStage(R, at("2027-02-15T00:00:00Z")), "vote");
  assert.equal(jamStage(R, at("2027-03-14T23:59:59Z")), "vote");
  assert.equal(jamStage(R, at("2027-03-15T00:00:00Z")), "review");
  assert.equal(jamStage(R, at("2027-03-18T00:00:00Z")), "results");
  assert.equal(jamStageEndsAt(R, at("2026-12-01T00:00:00Z")), R.buildOpensAt);
  assert.equal(jamStageEndsAt(R, at("2027-03-19T00:00:00Z")), null);
});

test("a vote weighs nothing below level 2, then 1 to 5 by level", () => {
  assert.deepEqual([0, 1, 2, 19, 20, 39, 40, 60, 80, 400].map((l) => jamVoteWeight(l)), [0, 0, 1, 1, 2, 2, 3, 4, 5, 5]);
});

test("voting is refused for the first reason that applies", () => {
  const ok = { stage: "vote", level: 5, secondsPlayed: 300, isOwnWorld: false };
  assert.equal(jamVoteRefusal(ok), null);
  assert.equal(jamVoteRefusal({ ...ok, stage: "build" }), "not_voting");
  assert.equal(jamVoteRefusal({ ...ok, isOwnWorld: true }), "own_world");
  assert.equal(jamVoteRefusal({ ...ok, level: 1 }), "level");
  assert.equal(jamVoteRefusal({ ...ok, secondsPlayed: 299 }), "play_more");
});

test("entering needs the build stage, an original new world, and room under the cap", () => {
  const ok = { stage: "build", declaredOriginal: true, entriesSoFar: 0, alreadyEntered: false };
  assert.equal(jamEntryRefusal(ok), null);
  assert.equal(jamEntryRefusal({ ...ok, stage: "warmup" }), "not_building");
  assert.equal(jamEntryRefusal({ ...ok, stage: "vote" }), "not_building");
  // New from the day the jam is announced, two weeks before entries open.
  assert.equal(jamIsNewWorld(at("2026-11-30T23:59:59Z")), false);
  assert.equal(jamIsNewWorld(at("2026-12-01T00:00:00Z")), true);
  assert.equal(jamEntryRefusal({ ...ok, declaredOriginal: false }), "not_original");
  assert.equal(jamEntryRefusal({ ...ok, entriesSoFar: 10 }), "too_many");
  assert.equal(jamEntryRefusal({ ...ok, alreadyEntered: true }), "already_entered");
});

test("the most votes wins, and a hundred in a category win", () => {
  const list = Array.from({ length: 120 }, (_, i) => entry(`e${i}`, `c${i}`, "games", 1000 - i));
  const placed = rankJam(list);
  const tierOf = (id) => placed.find((p) => p.entryId === id).tier;
  assert.deepEqual(["e0", "e1", "e2", "e3", "e9", "e10", "e29", "e30", "e99", "e100"].map(tierOf), ["gold", "silver", "bronze", "top10", "top10", "top30", "top30", "top100", "top100", null]);
  assert.equal(placed.find((p) => p.entryId === "e7").rank, 8);
});

test("equal votes: fewer players first, then the earlier entry", () => {
  const placed = rankJam([entry("late", "a", "games", 50, 30, 9), entry("early", "b", "games", 50, 30, 2), entry("fewer", "c", "games", 50, 20, 9)]);
  assert.deepEqual(placed.map((p) => p.entryId), ["fewer", "early", "late"]);
});

test("a creator keeps one category prize and the other place passes down", () => {
  const placed = rankJam([
    entry("g1", "star", "games", 900), entry("g2", "ann", "games", 800),
    entry("s1", "star", "stories", 700), entry("s2", "bo", "stories", 600), entry("s3", "cy", "stories", 500),
  ]);
  const of = (id) => placed.find((p) => p.entryId === id);
  // star leads both categories: keeps the gold with more votes, and bo takes the other gold
  assert.equal(of("g1").tier, "gold");
  assert.equal(of("s1").tier, null);
  assert.equal(of("s1").passedOver, true);
  assert.equal(of("s1").rank, 1);
  assert.equal(of("s2").tier, "gold");
  assert.equal(of("s3").tier, "silver");
  assert.equal(of("g2").tier, "silver");
});

test("a creator with two worlds in one category takes only the better place", () => {
  const placed = rankJam([entry("a1", "amy", "roleplay", 90), entry("a2", "amy", "roleplay", 80), entry("b1", "ben", "roleplay", 70)]);
  const of = (id) => placed.find((p) => p.entryId === id);
  assert.equal(of("a1").tier, "gold");
  assert.equal(of("a2").tier, null);
  assert.equal(of("b1").tier, "silver");
});

test("the bands without cash need enough players; the cash places do not skip", () => {
  const list = Array.from({ length: 40 }, (_, i) => entry(`e${i}`, `c${i}`, "games", 100 - i, i === 12 || i === 35 ? 3 : 40));
  const placed = rankJam(list);
  const of = (id) => placed.find((p) => p.entryId === id);
  assert.equal(of("e11").tier, "top30");
  assert.equal(of("e12").tier, null);
  assert.equal(of("e13").tier, "top30");
  // e12 left a place open, so the thirtieth world with enough players is e30, and the next band starts at e31.
  assert.equal(of("e30").tier, "top30");
  assert.equal(of("e31").tier, "top100");
  assert.equal(of("e35").tier, null);
  assert.equal(of("e36").tier, "top100");
  // A world with three players can still take a cash place: votes decide those.
  const cash = rankJam([entry("few", "a", "games", 90, 3), entry("many", "b", "games", 80, 400)]);
  assert.equal(cash.find((p) => p.entryId === "few").tier, "gold");
});

test("lanes, places paid and the cash total", () => {
  assert.deepEqual(jamLanesOf({ genre: "mystery", audience: "female", isNew: true, isFirstWorld: true, multiplayer: false, openSource: true }), ["genre:mystery", "audience:female", "open_source", "first_world"]);
  assert.deepEqual(jamLanesOf({ genre: null, audience: "all", isNew: false, isFirstWorld: false, multiplayer: false, openSource: false }), []);
  // Three genres few creators make, the two audiences, and four more.
  assert.deepEqual([...JAM_GENRES], ["mystery", "history", "scifi"]);
  assert.equal(JAM_LANES.length, 9);
  // The share cap is set so it never binds: every place up to the last one can pay.
  assert.equal(jamPlacesPaid(R.awards.lane, 14, R.awards.laneMaxShare), 14);
  assert.equal(jamPlacesPaid(R.awards.lane, 500, R.awards.laneMaxShare), 30);
  assert.equal(jamPlacesPaid(R.awards.lane, 1, R.awards.laneMaxShare), 1);
  assert.equal(jamPrizeAt(R.awards.newWorld, 1).cashUsd, 3000);
  assert.equal(jamPrizeAt(R.awards.newWorld, 7).cashUsd, 750);
  assert.equal(jamPrizeAt(R.awards.newWorld, 30).mushies, 50000);
  assert.equal(jamPrizeAt(R.awards.newWorld, 31), null);
  assert.equal(jamPrizeAt(R.awards.viralPost, 12).planId, "plus");
  assert.equal(R.awards.invite.rankUsd.reduce((x, y) => x + y, 0), 2500);
  // The cash is exactly $100,000, and the page announces $150,000 with mushies and memberships.
  assert.deepEqual(jamCash(), { ladder: 45750, newWorld: 9000, lanes: 16200, special: 25200, judges: 16000, pack: 2550, viral: 8000, invite: 2500, community: 13050, total: 100000 });
  assert.equal(R.prizePoolUsd, 150000);
  assert.deepEqual(jamPrizeCounts(), { perCategory: 100, ladder: 300, special: 300, judges: 12, community: 55 });
});

test("a genre and multiplayer are read from a world's tags", () => {
  assert.equal(jamGenreFromTags(["原创", "推理", "恋爱"]), "mystery");
  assert.equal(jamGenreFromTags(["Sci-Fi", "romance"]), "scifi");
  assert.equal(jamGenreFromTags(["名著"]), "history");
  // The popular genres have no award of their own.
  assert.equal(jamGenreFromTags(["恋爱", "模拟器", "fantasy", "搞笑"]), null);
  assert.equal(jamGenreFromTags(null), null);
  // 多人 is "multiple characters", not multiplayer.
  assert.equal(jamIsMultiplayer(["多人"]), false);
  assert.equal(jamIsMultiplayer(["联机"]), true);
  assert.equal(jamIsMultiplayer(["Multiplayer"]), true);
  assert.equal(jamIsMultiplayer([], true), true);
  assert.equal(jamIsMultiplayer(["单人"]), false);
});

test("hidden gem is the best share among the smaller worlds, whatever else they won", () => {
  assert.equal(jamHiddenGem([
    { entryId: "big", players: 900, voters: 880, tier: null },
    { entryId: "mid", players: 200, voters: 196, tier: null },
    // Ten friends who all voted: a perfect share, and too few players to count.
    { entryId: "tiny", players: 10, voters: 10, tier: null },
    { entryId: "winner", players: 40, voters: 40, tier: "bronze" },
    { entryId: "gem", players: 52, voters: 45, tier: null },
    { entryId: "ok", players: 60, voters: 30, tier: "top30" },
  ]), "winner");
  assert.equal(jamHiddenGem([]), null);
  assert.equal(jamHiddenGem([{ entryId: "tiny", players: 10, voters: 10, tier: null }]), null);
});

test("a shifted jam keeps its lengths and moves its stage", () => {
  const moved = shiftJam(R, -10);
  assert.equal(moved.buildOpensAt, "2026-12-05T00:00:00.000Z");
  assert.equal(Date.parse(moved.voteClosesAt) - Date.parse(moved.buildClosesAt), Date.parse(R.voteClosesAt) - Date.parse(R.buildClosesAt));
  assert.equal(jamStage(moved, new Date("2026-12-08T00:00:00Z")), "build");
  assert.equal(jamStage(R, new Date("2026-12-08T00:00:00Z")), "warmup");
});

const tally = (id, creator, category, votes, extra = {}) => ({ entryId: id, creatorId: creator, category, enteredAt: at("2026-12-20T00:00:00Z"), isNew: false, lanes: [], votes, voters: votes, players: votes * 2, ...extra });

test("results: the ladder, then one special award per creator, passing down", () => {
  const list = [
    tally("big", "a", "games", 900, { isNew: true, lanes: ["genre:mystery", "open_source"] }),
    tally("mid", "b", "games", 500, { isNew: true, lanes: ["genre:mystery", "open_source"] }),
    tally("low", "c", "games", 300, { isNew: true, lanes: ["genre:mystery", "open_source"] }),
    tally("tiny", "d", "games", 100, { lanes: ["genre:mystery", "open_source"] }),
    tally("none", "e", "games", 0, { isNew: true, lanes: ["genre:mystery"] }),
    tally("x5", "f", "stories", 50, { lanes: ["open_source"] }), tally("x6", "g", "stories", 40, { lanes: ["open_source"] }),
  ];
  const wins = jamResults(list);
  const of = (id) => wins.filter((w) => w.entryId === id).map((w) => `${w.award}#${w.place}`);
  // big leads everything: it keeps the ladder gold and Best New World (the most valuable special), and steps out of the lanes.
  assert.deepEqual(of("big"), ["category:games#1", "new_world#1"]);
  // mid is next for Best New World (2nd, $1,500), worth more than first in a lane, so it steps out of the lanes too.
  assert.deepEqual(of("mid"), ["category:games#2", "new_world#2"]);
  // low is 3rd new world ($1,500), which beats first in a lane ($1,000).
  assert.deepEqual(of("low"), ["category:games#3", "new_world#3"]);
  // tiny is not new: with the three above gone it leads both of its lanes, which pay the same, and keeps one.
  // It also has the best share in the smaller half for Hidden Gem, which every entry is considered for, outside the limit.
  assert.deepEqual(of("tiny"), ["category:games#4", "hidden_gem#1", "genre:mystery#1"]);
  // A world nobody voted for wins nothing special.
  assert.deepEqual(of("none"), ["category:games#5"]);
  assert.deepEqual(of("x5"), ["category:stories#1", "hidden_gem#2", "open_source#1"]);
  assert.deepEqual(of("x6"), ["category:stories#2", "hidden_gem#3", "open_source#2"]);
  assert.equal(wins.find((w) => w.award === "new_world" && w.place === 1).cashUsd, 3000);
  assert.equal(wins.find((w) => w.award === "category:games" && w.place === 4).planId, "plus");
});

test("results: a creator takes one special award, however many worlds they entered", () => {
  const list = [
    tally("a-new", "amy", "games", 900, { isNew: true }),
    // A special award pays at most half of the worlds in it: a second new world, so the first can win.
    tally("z-new", "zoe", "roleplay", 100, { isNew: true }),
    tally("a-open", "amy", "stories", 800, { lanes: ["open_source"] }),
    tally("b-open", "ben", "stories", 700, { lanes: ["open_source"] }),
    tally("c-open", "cat", "stories", 600, { lanes: ["open_source"] }),
    tally("d-open", "dan", "stories", 500, { lanes: ["open_source"] }),
  ];
  const wins = jamResults(list);
  const special = (creator) => wins.filter((w) => !w.award.startsWith("category:") && list.find((x) => x.entryId === w.entryId).creatorId === creator).map((w) => `${w.award}#${w.place}`);
  // amy leads Best New World and Open-Source with two different worlds: she keeps the one worth more, and ben is first in the other.
  assert.deepEqual(special("amy"), ["new_world#1"]);
  assert.deepEqual(special("ben"), ["open_source#1"]);
  // Hidden Gem considers every entry and sits outside the one-special limit.
  assert.deepEqual(special("cat"), ["hidden_gem#1", "open_source#2"]);
  // She still wins in one category only: the better of her two places.
  assert.deepEqual(wins.filter((w) => w.award.startsWith("category:") && w.entryId.startsWith("a-")).map((w) => w.award), ["category:games"]);
});

test("results: hidden gem", () => {
  const many = Array.from({ length: 12 }, (_, i) => tally(`g${i}`, `c${i}`, "games", 1000 - i * 10, { players: 3000 }));
  const list = [
    ...many,
    tally("loved", "z1", "games", 36, { voters: 36, players: 40, lanes: ["hidden_gem"] }),
    tally("liked", "z2", "games", 30, { voters: 30, players: 60, lanes: ["hidden_gem"] }),
    tally("few", "z3", "games", 12, { voters: 12, players: 12, lanes: ["hidden_gem"] }),
    // Nobody chooses Hidden Gem: every entry is considered. This one is behind on its share.
    tally("shy", "z4", "games", 20, { voters: 20, players: 30 }),
  ];
  const wins = jamResults(list);
  // These three sit below the cash places of Games. "few" has too few players; "loved" has the higher share of players who voted.
  assert.equal(wins.find((w) => w.award === "hidden_gem" && w.place === 1)?.entryId, "loved");
});

test("results: the judges' awards are given as chosen, on top of everything else", () => {
  const list = [
    tally("top", "a", "games", 900, { isNew: true }),
    tally("new2", "d", "games", 10, { isNew: true }),
    tally("quiet", "b", "stories", 0, { players: 0 }),
    tally("other", "c", "roleplay", 40),
  ];
  const picks = [
    { award: "visuals", place: 1, entryId: "top" }, { award: "concept", place: 1, entryId: "top" },
    { award: "concept", place: 2, entryId: "quiet" }, { award: "concept", place: 3, entryId: "other" },
    { award: "story", place: 1, entryId: "quiet" },
    // Ignored: a world that is not in the jam, a place that does not exist, the same world twice, a place already given.
    { award: "sound", place: 1, entryId: "gone" }, { award: "story", place: 4, entryId: "other" },
    { award: "visuals", place: 2, entryId: "top" }, { award: "story", place: 1, entryId: "other" },
  ];
  const wins = jamResults(list, R, picks);
  const of = (id) => wins.filter((w) => w.entryId === id).map((w) => `${w.award}#${w.place}`);
  // The leader keeps its category prize and its special award, and takes two judges' awards as well.
  assert.deepEqual(of("top"), ["category:games#1", "craft:concept#1", "craft:visuals#1", "new_world#1"]);
  // A world nobody voted for or played can still be the judges' choice.
  assert.deepEqual(of("quiet"), ["category:stories#1", "craft:concept#2", "craft:story#1"]);
  assert.deepEqual(of("other"), ["category:roleplay#1", "craft:concept#3", "hidden_gem#1"]);
  assert.equal(wins.find((w) => w.award === "craft:visuals").cashUsd, 3000);
  assert.equal(wins.find((w) => w.award === "craft:concept" && w.place === 2).cashUsd, 500);
  assert.equal(wins.some((w) => w.award === "craft:sound"), false);
  // Without picks there are no judges' awards.
  assert.equal(jamResults(list).some((w) => w.award.startsWith("craft:")), false);
});

test("the most viral post: one place a person, and the floor for the rest", () => {
  const post = (id, userId, score, day = 20) => ({ id, userId, score, at: at(`2026-12-${day}T00:00:00Z`) });
  const wins = jamPostWins([
    post("p1", "amy", 500_000), post("p2", "amy", 80_000), post("p3", "ben", 80_000, 21), post("p4", "cat", 80_000, 19),
    post("p5", "dan", 9_000), post("p6", "amy", 4_000), post("p7", "eve", 0),
  ]);
  const of = (id) => wins.find((w) => w.id === id);
  assert.deepEqual(wins.filter((w) => w.place > 0).map((w) => w.id), ["p1", "p4", "p3", "p5"]);
  assert.equal(of("p1").cashUsd, 2500);
  // Equal views: the post put up earlier is ahead.
  assert.equal(of("p4").place, 2);
  assert.equal(of("p3").cashUsd, 1000);
  // amy's second post does not take a place, but it passed 10,000 views; her third did not.
  assert.deepEqual([of("p2").place, of("p2").mushies], [0, 20000]);
  assert.equal(of("p6"), undefined);
  // A post nobody counted any views for wins nothing.
  assert.equal(of("p7"), undefined);
});

test("the best resource pack needs ten installs to place", () => {
  const pack = (id, userId, score) => ({ id, userId, score, at: at("2026-12-20T00:00:00Z") });
  const wins = jamPackWins([pack("k1", "amy", 40), pack("k2", "amy", 30), pack("k3", "ben", 12), pack("k4", "cat", 9)]);
  assert.deepEqual(wins.map((w) => `${w.id}#${w.place}`), ["k1#1", "k3#2"]);
  assert.equal(wins[0].cashUsd, 1250);
});

test("special awards: the one the creator chose, if the world qualifies", () => {
  const world = { isNew: false, isFirstWorld: false, audience: "male", openSource: true, multiplayer: false };
  assert.deepEqual(jamEntryLanes("genre:mystery", world), { isNew: false, lanes: ["genre:mystery"] });
  // Hidden Gem is not chosen: every entry is considered at the results.
  assert.deepEqual(jamEntryLanes("hidden_gem", world), { isNew: false, lanes: [] });
  assert.equal(JAM_SPECIAL_CHOICES.length, 9);
  assert.equal(JAM_SPECIAL_CHOICES.includes("hidden_gem"), false);
  assert.deepEqual(jamEntryLanes("new_world", { ...world, isNew: true }), { isNew: true, lanes: [] });
  assert.deepEqual(jamEntryLanes(null, { ...world, isNew: true }), { isNew: false, lanes: [] });
  for (const bad of ["new_world", "first_world", "audience:female", "multiplayer", "nonsense", "genre:romance"]) assert.deepEqual(jamEntryLanes(bad, world), { isNew: false, lanes: [] }, bad);
  assert.equal(jamSpecialRefusal("new_world", world), "not_new");
  assert.equal(jamSpecialRefusal("first_world", world), "not_first");
  assert.equal(jamSpecialRefusal("audience:female", world), "audience");
  assert.equal(jamSpecialRefusal("multiplayer", world), "not_multiplayer");
  assert.equal(jamSpecialRefusal("open_source", { ...world, openSource: false }), "not_open");
  assert.equal(jamSpecialRefusal("genre:scifi", world), null);
});

test("top inviter: the most season tickets win the cash places", () => {
  const d = (day) => new Date(`2027-01-${String(day).padStart(2, "0")}T00:00:00Z`);
  const wins = jamInviteWins([
    { userId: "a", tickets: 60, reachedAt: d(5) }, { userId: "b", tickets: 60, reachedAt: d(3) },
    { userId: "c", tickets: 20, reachedAt: d(1) }, { userId: "z", tickets: 0, reachedAt: null },
    ...Array.from({ length: 4 }, (_, i) => ({ userId: `x${i}`, tickets: 5, reachedAt: d(9) })),
  ]);
  // Equal tickets: whoever got there first is ahead. Nobody with no tickets is listed.
  assert.deepEqual(wins.map((w) => w.userId), ["b", "a", "c", "x0", "x1", "x2", "x3"]);
  assert.deepEqual(wins.map((w) => w.cashUsd), [1000, 600, 400, 300, 200, 0, 0]);
  // The mushie pool is paid week by week, not here.
  assert.ok(wins.every((w) => w.mushies === 0));
  assert.deepEqual(jamInviteWins([]), []);
});

test("the whole jam in dollars: cash, mushies at 1,000 to the dollar, memberships at list price", () => {
  const v = jamValue();
  assert.equal(v.cashUsd, 100_000);
  assert.deepEqual(v.mushies, { ladder: 12_300_000, newWorld: 2_150_000, lanes: 10_890_000, judges: 2_000_000, pack: 610_000, viral: 3_000_000, invite: R.awards.invite.poolMushies, total: 30_950_000 + R.awards.invite.poolMushies });
  // 3 x (6 months Ascendant + 3 months Ascendant + 3 months Diamond + 7 x 3 months Platinum + 20 x 1 month Platinum), and 30 x 1 month Platinum for posts.
  assert.equal(v.plansUsd.total, 3 * (6 * 98 + 3 * 98 + 3 * 48 + 7 * 3 * 18 + 20 * 18) + 30 * 18);
  assert.equal(v.extrasUsd, Math.round(v.mushies.total / 1000) + v.plansUsd.total);
  assert.equal(v.totalUsd, v.cashUsd + v.extrasUsd);
  // The pool that would make the total exactly the announced figure.
  assert.equal(R.awards.invite.poolMushies, 13_218_000);
  assert.equal(v.totalUsd, R.prizePoolUsd);
});

test("an active friend, as the rules page quotes it, is what the referral check counts", () => {
  const first = new Date("2026-12-20T10:00:00Z");
  const later = (h) => new Date(first.getTime() + h * 3_600_000);
  const { apartHours, turns, seconds } = JAM_ACTIVE_FRIEND;
  assert.equal(qualifiesReferral({ turns, seconds: 0, firstPlayAt: first, lastPlayAt: later(apartHours) }).qualified, true);
  assert.equal(qualifiesReferral({ turns: 0, seconds, firstPlayAt: first, lastPlayAt: later(apartHours) }).qualified, true);
  assert.equal(qualifiesReferral({ turns: turns - 1, seconds: seconds - 1, firstPlayAt: first, lastPlayAt: later(apartHours) }).qualified, false);
  assert.equal(qualifiesReferral({ turns, seconds, firstPlayAt: first, lastPlayAt: later(apartHours - 0.01) }).qualified, false);
});

test("invite weeks: fifteen, seven whole days from Wed Dec 2 (Wednesday to Tuesday), the last one short, each paid on the Thursday after", () => {
  const weeks = jamInviteWeeks(R);
  assert.equal(weeks.length, 15);
  const iso = (w) => [w.startsAt.toISOString(), w.endsAt.toISOString(), w.payAt.toISOString()];
  // Wed Dec 2 to Tue Dec 8, a whole week; settled when it ends, paid Thu Dec 10.
  assert.deepEqual(iso(weeks[0]), ["2026-12-02T00:00:00.000Z", "2026-12-09T00:00:00.000Z", "2026-12-10T00:00:00.000Z"]);
  assert.deepEqual(iso(weeks[1]), ["2026-12-09T00:00:00.000Z", "2026-12-16T00:00:00.000Z", "2026-12-17T00:00:00.000Z"]);
  // The last: Wed Mar 10 to the close of voting at the end of Sun Mar 14; paid Thu Mar 18.
  assert.deepEqual(iso(weeks[14]), ["2027-03-10T00:00:00.000Z", "2027-03-15T00:00:00.000Z", "2027-03-18T00:00:00.000Z"]);
  assert.equal(weeks[14].endsAt.toISOString(), R.voteClosesAt);
  const day = 86_400_000;
  assert.ok(weeks.slice(0, -1).every((w) => w.endsAt.getTime() - w.startsAt.getTime() === 7 * day));
  const utc = (d) => new Intl.DateTimeFormat("en-US", { timeZone: JAM_TIME_ZONE, weekday: "short", hour: "numeric", hourCycle: "h23" }).format(d);
  assert.ok(weeks.every((w) => utc(w.startsAt) === "Wed, 00"));
  assert.ok(weeks.every((w) => utc(w.payAt) === "Thu, 00"));
  assert.equal(jamInviteWeekAt(new Date("2026-12-01T23:59:59Z")), null);
  assert.equal(jamInviteWeekAt(new Date("2026-12-02T00:00:00Z")), 1);
  assert.equal(jamInviteWeekAt(new Date("2026-12-08T23:59:59Z")), 1);
  assert.equal(jamInviteWeekAt(new Date("2026-12-09T00:00:00Z")), 2);
  assert.equal(jamInviteWeekAt(new Date("2027-03-14T23:59:59Z")), 15);
  assert.equal(jamInviteWeekAt(new Date("2027-03-15T00:00:00Z")), null);
  assert.equal(R.inviteOpensAt, jamMidnight("2026-12-02").toISOString());
});

test("the jam's dates are UTC midnights, and the zone math still holds for a zone with daylight saving", () => {
  assert.equal(JAM_TIME_ZONE, "UTC");
  assert.equal(jamMidnight("2026-12-15").toISOString(), "2026-12-15T00:00:00.000Z");
  assert.equal(R.voteClosesAt, "2027-03-15T00:00:00.000Z");
  assert.equal(jamMidnight("2027-03-15", "America/Los_Angeles").toISOString(), "2027-03-15T07:00:00.000Z");
  assert.equal(jamMidnight("2027-03-14", "America/Los_Angeles").toISOString(), "2027-03-14T08:00:00.000Z");
});

test("invite pool: a week's pool is what is left over the weeks left; a ticket is worth at most 1,000 and a person takes at most 100,000", () => {
  // Plenty of pool, few tickets: every ticket hits the 1,000 cap, and the rest rolls on.
  const quiet = jamInviteWeekPay({ poolLeft: 13_218_000, weeksLeft: 15, tickets: [{ userId: "a", tickets: 30 }, { userId: "b", tickets: 4 }] });
  assert.equal(quiet.pool, Math.floor(13_218_000 / 15));
  assert.deepEqual(quiet.payouts.map((p) => [p.userId, p.mushies]), [["a", 30_000], ["b", 4_000]]);
  assert.equal(quiet.paid, 34_000);
  // One person with many tickets: capped at 100,000 for the week.
  const big = jamInviteWeekPay({ poolLeft: 13_218_000, weeksLeft: 15, tickets: [{ userId: "a", tickets: 500 }, { userId: "b", tickets: 10 }] });
  assert.deepEqual(big.payouts.map((p) => p.mushies), [100_000, 10_000]);
  // A crowded week: the pool is split by tickets, rounded down, and never overrun.
  const busy = jamInviteWeekPay({ poolLeft: 1_000_000, weeksLeft: 1, tickets: [{ userId: "a", tickets: 2_000 }, { userId: "b", tickets: 1_000 }, { userId: "c", tickets: 7 }] });
  assert.deepEqual(busy.payouts.map((p) => p.mushies), [100_000, 100_000, Math.floor(1_000_000 * 7 / 3_007)]);
  assert.ok(busy.paid <= busy.pool);
  // A held person's tickets count in the total but their share stays in the pool.
  const held = jamInviteWeekPay({ poolLeft: 300_000, weeksLeft: 1, tickets: [{ userId: "a", tickets: 200 }, { userId: "b", tickets: 100 }], held: new Set(["a"]) });
  assert.deepEqual(held.payouts.map((p) => [p.userId, p.mushies]), [["b", 100_000], ["a", 0]]);
  // An empty week pays nothing.
  assert.equal(jamInviteWeekPay({ poolLeft: 100, weeksLeft: 3, tickets: [] }).paid, 0);
});

test("invite pool: what weeks do not pay rolls forward, the rest is shared by season tickets, and the total never passes the pool", () => {
  let left = R.awards.invite.poolMushies;
  const season = new Map();
  for (let w = 1; w <= 15; w++) {
    const tickets = w % 3 === 0 ? [] : [{ userId: "a", tickets: 40 * w }, { userId: "b", tickets: 7 }];
    const week = jamInviteWeekPay({ poolLeft: left, weeksLeft: 16 - w, tickets });
    if (w === 2) assert.equal(week.pool, Math.floor((R.awards.invite.poolMushies - 47_000) / 14));
    left -= week.paid;
    for (const t of tickets) season.set(t.userId, (season.get(t.userId) ?? 0) + t.tickets);
  }
  assert.ok(left > 0);
  const final = jamInviteFinalPay({ poolLeft: left, tickets: [...season].map(([userId, tickets]) => ({ userId, tickets })) });
  const total = [...season.values()].reduce((a, b) => a + b, 0);
  assert.equal(final.payouts.find((p) => p.userId === "b").mushies, Math.floor((left * season.get("b")) / total));
  assert.ok(final.paid <= left && left - final.paid < final.payouts.length);
  assert.equal(jamInviteTicketEstimate(1_000_000, 50), 1_000);
  assert.equal(jamInviteTicketEstimate(1_000_000, 5_000), 200);
});

test("results: Hidden Gem sits outside the one-special limit; a special award needs 10 players; ties on share go to more voters", () => {
  const many = Array.from({ length: 12 }, (_, i) => tally(`g${i}`, `c${i}`, "games", 1000 - i * 10, { players: 3000 }));
  const list = [
    ...many,
    // All below the cash places of Games. gem leads Open-Source (with three others in it) and has the best share of players who voted.
    tally("gem", "z1", "games", 36, { voters: 36, players: 40, lanes: ["open_source"] }),
    tally("o2", "z2", "games", 30, { voters: 30, players: 300, lanes: ["open_source"] }),
    tally("o3", "z3", "games", 20, { voters: 20, players: 300, lanes: ["open_source"] }),
    // Nine players: never places in a special award, however it is voted.
    tally("o4", "z4", "games", 25, { voters: 9, players: 9, lanes: ["open_source"] }),
    // Same share as "pair" (0.5) with more voters: ahead of it.
    tally("half", "z5", "games", 20, { voters: 20, players: 40 }),
    tally("pair", "z6", "games", 16, { voters: 16, players: 32 }),
  ];
  const wins = jamResults(list);
  const of = (id) => wins.filter((w) => w.entryId === id && !w.award.startsWith("category:")).map((w) => `${w.award}#${w.place}`);
  assert.deepEqual(of("gem"), ["hidden_gem#1", "open_source#1"]);
  assert.deepEqual(of("o4"), []);
  const gems = wins.filter((w) => w.award === "hidden_gem").map((w) => w.entryId);
  assert.ok(gems.indexOf("half") < gems.indexOf("pair") || !gems.includes("pair"));
  assert.ok(gems.includes("half"));
});

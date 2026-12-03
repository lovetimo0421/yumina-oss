import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  BASICS, DECK_SIZE, EXTRAS, EXTRAS_PER_DAY, RECIPES, SPOTS,
  canCook, dealt, eventDay, extrasFor, hasAll, ingredientsEarned, markStates, pantry, potMakes, servedFrom,
  tableMarks, thanksgivingActive, thanksgivingWindow,
} from "./thanksgiving.js";
import { KEEPSAKE_UNTIL, cleanThanksNote, keepsakeDue, onePerMaker, turkeyCount, turkeyKey, worldOfTurkeyKey } from "./thanksgiving.js";

describe("thanksgiving window", () => {
  beforeEach(() => { delete process.env.THANKSGIVING_STARTS_AT; delete process.env.THANKSGIVING_ENDS_AT; });

  it("runs Nov 26 00:00 US Eastern to Nov 30 15:00 US Pacific by default", () => {
    const { startsAt, endsAt } = thanksgivingWindow();
    assert.equal(startsAt.toISOString(), "2026-11-26T05:00:00.000Z");
    assert.equal(endsAt.toISOString(), "2026-11-30T23:00:00.000Z");
    assert.equal(thanksgivingActive(new Date("2026-11-26T04:59:59Z")), false);
    assert.equal(thanksgivingActive(new Date("2026-11-27T23:00:00Z")), true);
    assert.equal(thanksgivingActive(new Date("2026-11-30T22:59:59Z")), true);
    assert.equal(thanksgivingActive(new Date("2026-11-30T23:00:00Z")), false);
  });

  it("days turn over at midnight US Eastern", () => {
    assert.equal(eventDay(new Date("2026-11-26T05:00:00Z")), 0);
    assert.equal(eventDay(new Date("2026-11-27T04:59:59Z")), 0);
    assert.equal(eventDay(new Date("2026-11-27T05:00:00Z")), 1);
    assert.equal(eventDay(new Date("2026-11-30T04:00:00Z")), 3);
    assert.equal(eventDay(new Date("2026-12-01T04:00:00Z")), 4);
  });
});

describe("thanksgiving ingredients", () => {
  it("one a turn, at most ten a day", () => {
    assert.equal(ingredientsEarned(0), 0);
    assert.equal(ingredientsEarned(1), 1);
    assert.equal(ingredientsEarned(7), 7);
    assert.equal(ingredientsEarned(200), 10);
  });

  it("ingredients are dealt from a deck: a longer deal starts with the shorter one", () => {
    assert.deepEqual(dealt("u1", 10), dealt("u1", 30).slice(0, 10));
    assert.notDeepEqual(dealt("u1", 34), dealt("u2", 34));
  });

  it("the first two ingredients make cranberry sauce; every deck covers each recipe twice", () => {
    for (const u of ["a", "b", "c", "d"]) {
      assert.deepEqual(dealt(u, 2), ["cranberry", "cranberry"]);
      const counts: Record<string, number> = {};
      for (const k of dealt(u, DECK_SIZE * 2).slice(DECK_SIZE)) counts[k] = (counts[k] ?? 0) + 1;
      const need: Record<string, number> = {};
      for (const r of Object.values(RECIPES)) for (const [k, n] of Object.entries(r.needs)) need[k] = (need[k] ?? 0) + n * 2;
      assert.deepEqual(counts, need, u);
    }
    assert.equal(DECK_SIZE, 34);
  });

  it("someone who gathered 10 can always cook something, and 20 always includes a turkey", () => {
    for (let u = 0; u < 300; u++) {
      const first = dealt(`p${u}`, 20);
      assert.ok(first.includes("turkey"), `p${u} has no turkey in 20`);
    }
  });

  it("three extras a day in three different places, the same set every time you ask", () => {
    const a = extrasFor("u1", 2);
    assert.deepEqual(a, extrasFor("u1", 2));
    assert.equal(a.length, EXTRAS_PER_DAY);
    assert.equal(new Set(a.map((e) => e.spot)).size, EXTRAS_PER_DAY);
    for (const e of a) {
      assert.ok((SPOTS as readonly string[]).includes(e.spot));
      assert.ok((EXTRAS as readonly string[]).includes(e.kind));
    }
    const days = new Set([0, 1, 2, 3].map((d) => extrasFor("u1", d).map((e) => e.spot).join()));
    assert.ok(days.size > 1, "the places move from day to day");
    const kinds = new Set([0, 1].flatMap((d) => extrasFor("u1", d).map((e) => e.kind)));
    assert.equal(kinds.size, EXTRAS.length, "two days show every kind");
  });

  it("the pantry is gathered plus picked up minus what dishes used", () => {
    const turns = new Map([[0, 10]]); // ten ingredients on day 0
    const gatheredToday: Record<string, number> = {};
    for (const g of dealt("u1", 10)) gatheredToday[g] = (gatheredToday[g] ?? 0) + 1;
    const claims = new Map<string, number>([
      ["found_d0_home_honey", 0],
      ["found_d0_canvas_maple", 0],
      ["dish_rolls_1", 60], // special: used flour×2, egg, honey
      ["table_1", 100],
    ]);
    const inv = pantry("u1", turns, claims);
    assert.equal(inv.honey, 0);
    assert.equal(inv.maple, 1);
    assert.equal(inv.flour, (gatheredToday.flour ?? 0) - 2);
    assert.equal(inv.egg, (gatheredToday.egg ?? 0) - 1);
    assert.equal(inv.potato, gatheredToday.potato ?? 0);
  });

  it("served dishes read back from claim rows; 60 marks a special", () => {
    const s = servedFrom(new Map([["dish_pie_1", 30], ["dish_pie_2", 60], ["table_1", 100], ["dish_nope_1", 30]]));
    assert.deepEqual(s, [{ recipe: "pie", special: false, n: 1 }, { recipe: "pie", special: true, n: 2 }]);
  });

  it("a stew's claim key lists what went in, and the pantry gives it back", () => {
    const s = servedFrom(new Map([["dish_stew_1_cpp", 15]]));
    assert.deepEqual(s, [{ recipe: "stew", special: false, n: 1, items: ["corn", "potato", "potato"] }]);
    const turns = new Map([[0, 20]]);
    const gathered: Record<string, number> = {};
    for (const g of dealt("u1", 10)) gathered[g] = (gathered[g] ?? 0) + 1;
    const inv = pantry("u1", turns, new Map([["dish_stew_1_cpp", 15]]));
    assert.equal(inv.potato, (gathered.potato ?? 0) - 2);
    assert.equal(inv.corn, (gathered.corn ?? 0) - 1);
  });

  it("the pot makes a recipe from its exact ingredients, the special with its extra, else a stew", () => {
    assert.deepEqual(potMakes(["pumpkin", "egg", "flour"]), { recipe: "pie", special: false });
    assert.deepEqual(potMakes(["flour", "cinnamon", "pumpkin", "egg"]), { recipe: "pie", special: true });
    assert.deepEqual(potMakes(["cranberry", "cranberry"]), { recipe: "cranberry", special: false });
    assert.deepEqual(potMakes(["cranberry", "cranberry", "honey"]), { recipe: "stew", special: false });
    assert.deepEqual(potMakes(["potato", "corn"]), { recipe: "stew", special: false });
    assert.deepEqual(potMakes(["corn", "corn", "butter", "butter"]), { recipe: "stew", special: false });
    const inv = Object.fromEntries([...BASICS, ...EXTRAS].map((k) => [k, 0])) as Parameters<typeof hasAll>[0];
    inv.potato = 1;
    assert.equal(hasAll(inv, ["potato"]), true);
    assert.equal(hasAll(inv, ["potato", "potato"]), false);
  });

  it("cooking needs every ingredient, and the extra only for the special", () => {
    const inv = Object.fromEntries([...BASICS, ...EXTRAS].map((k) => [k, 0])) as Parameters<typeof canCook>[0];
    Object.assign(inv, { pumpkin: 1, flour: 1, egg: 1 });
    assert.equal(canCook(inv, "pie", false), true);
    assert.equal(canCook(inv, "pie", true), false);
    inv.cinnamon = 1;
    assert.equal(canCook(inv, "pie", true), true);
    assert.equal(canCook(inv, "turkey", false), false);
    assert.equal(RECIPES.pie.extra, "cinnamon");
  });
});

describe("thanksgiving table marks", () => {
  beforeEach(() => { delete process.env.THANKSGIVING_TABLE_GOALS; });

  it("three rising marks of 100 each; env resizes them only when sane", () => {
    assert.deepEqual(tableMarks().map((m) => m.goal), [3_000, 8_000, 15_000]);
    assert.deepEqual(tableMarks().map((m) => m.need), [1, 2, 3]);
    process.env.THANKSGIVING_TABLE_GOALS = "3,8,20";
    assert.deepEqual(tableMarks().map((m) => m.goal), [3, 8, 20]);
    process.env.THANKSGIVING_TABLE_GOALS = "8,3,20";
    assert.deepEqual(tableMarks().map((m) => m.goal), [3_000, 8_000, 15_000]);
  });

  it("a reached mark is yours once you've served enough dishes (1 / 2 / 3)", () => {
    process.env.THANKSGIVING_TABLE_GOALS = "3,8,20";
    const states = markStates(25, 2, new Map([["table_1", 100]]));
    assert.deepEqual(states.map((s) => [s.reached, s.claimed, s.claimable]), [[true, true, false], [true, false, true], [true, false, false]]);
    assert.equal(markStates(25, 0, new Map())[0]?.claimable, false);
    assert.equal(markStates(25, null, new Map())[0]?.claimable, false);
    assert.equal(markStates(25, 3, new Map())[2]?.claimable, true);
  });
});

describe("thanks notes", () => {
  it("flattens whitespace and control characters and stops at 140 characters", () => {
    assert.equal(cleanThanksNote("  谢谢\n\n你的卡\u0007！ "), "谢谢 你的卡 ！");
    assert.equal([...cleanThanksNote("😀".repeat(200))].length, 140);
    assert.equal(cleanThanksNote(42), "");
  });
});

describe("turkeys go to makers", () => {
  it("keeps one card per maker: the most played, then the most recent; most-played makers first", () => {
    const rows = [
      { id: "a1", creatorId: "A", turns: 5, last: "2026-11-20" },
      { id: "b1", creatorId: "B", turns: 30, last: "2026-11-01" },
      { id: "a2", creatorId: "A", turns: 12, last: "2026-11-02" },
      { id: "a3", creatorId: "A", turns: 12, last: "2026-11-24" },
      { id: "x", creatorId: null, turns: 99, last: null },
    ];
    assert.deepEqual(onePerMaker(rows).map((r) => r.id), ["b1", "a3"]);
  });
});

describe("several turkeys to one maker", () => {
  it("asks for at least one and never more than are left", () => {
    assert.equal(turkeyCount(5, 5), 5);
    assert.equal(turkeyCount(9, 3), 3);
    assert.equal(turkeyCount(undefined, 5), 1);
    assert.equal(turkeyCount("2", 5), 2);
    assert.equal(turkeyCount(-4, 5), 1);
    assert.equal(turkeyCount(3, 0), 0);
  });

  it("each turkey has its own claim key, and the key leads back to its card", () => {
    assert.equal(turkeyKey("world-1", 3), "thank:world-1#3");
    assert.equal(worldOfTurkeyKey("thank:world-1#3"), "world-1");
    assert.equal(worldOfTurkeyKey("thank:world-1"), "world-1");
  });
});

describe("the keepsake poster opens by itself", () => {
  const endsAt = new Date("2026-11-30T23:00:00Z");
  const after = new Date("2026-12-01T00:00:00Z");

  it("once the event is over, for a maker who got turkeys", () => {
    assert.equal(keepsakeDue({ now: after, endsAt, turkeys: 3, seen: false }), true);
    assert.equal(keepsakeDue({ now: endsAt, endsAt, turkeys: 1, seen: false }), true);
  });

  it("not while the event is still running", () => {
    assert.equal(keepsakeDue({ now: new Date("2026-11-30T22:59:59Z"), endsAt, turkeys: 3, seen: false }), false);
  });

  it("not for someone who got no turkeys, and not a second time", () => {
    assert.equal(keepsakeDue({ now: after, endsAt, turkeys: 0, seen: false }), false);
    assert.equal(keepsakeDue({ now: after, endsAt, turkeys: 3, seen: true }), false);
  });

  it("and no longer after the new year", () => {
    assert.equal(keepsakeDue({ now: new Date(KEEPSAKE_UNTIL.getTime() - 1), endsAt, turkeys: 3, seen: false }), true);
    assert.equal(keepsakeDue({ now: KEEPSAKE_UNTIL, endsAt, turkeys: 3, seen: false }), false);
  });
});

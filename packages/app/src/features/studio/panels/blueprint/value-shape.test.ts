import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { Reaction, Variable } from "@yumina/engine";
import { itemCount, numberFacts, ruleAmounts, withRuleAmount, parseFieldEdit, runOf, scaleDomain, shapeOf, stepsToReach, targetFor, withField, withNewItem, withoutItem } from "./value-shape";

const books = [
  { id: "book-grey", title: "The Grey Lighthouse", mood: "lonely", price: 12 },
  { id: "book-rain", title: "Rain Ledger", mood: "calm", price: 8 },
];

test("a list of things is records titled by their name field", () => {
  const shape = shapeOf(books);
  assert.equal(shape?.kind, "records");
  if (shape?.kind !== "records") return;
  assert.deepEqual(shape.items.map((i) => i.title), ["The Grey Lighthouse", "Rain Ledger"]);
  assert.equal(shape.items[0]!.titleField, "title");
  // The title is not repeated as a field; the id still is, so it can be read.
  assert.deepEqual(shape.items[0]!.fields.map((f) => f.name), ["id", "mood", "price"]);
});

test("an object of objects is records keyed by name; flat objects and empty lists are left as text", () => {
  const shape = shapeOf({ chen: { mood: 3 }, lin: { mood: 5 } });
  assert.equal(shape?.kind, "records");
  if (shape?.kind === "records") assert.deepEqual(shape.items.map((i) => i.title), ["chen", "lin"]);
  assert.equal(shapeOf({ gold: 3, hp: 10 }), null);
  assert.equal(shapeOf([]), null);
  assert.equal(shapeOf([1, { a: 1 }]), null);
  assert.equal(shapeOf(["tea", "ink"])?.kind, "words");
});

test("the row says how many things a list holds", () => {
  assert.equal(itemCount(books), 2);
  assert.equal(itemCount([]), 0);
  assert.equal(itemCount({ a: { x: 1 }, b: { x: 2 } }), 2);
  assert.equal(itemCount({ gold: 3 }), null);
});

test("editing a card keeps the field's kind and never mutates the value", () => {
  assert.equal(parseFieldEdit(12, "15"), 15);
  assert.equal(parseFieldEdit(12, "lots"), "lots");
  assert.equal(parseFieldEdit(false, "true"), true);
  assert.deepEqual(parseFieldEdit(["a"], "a、b, c"), ["a", "b", "c"]);
  const next = withField(books, "1", "price", 9) as typeof books;
  assert.equal(next[1]!.price, 9);
  assert.equal(books[1]!.price, 8);
  assert.equal((withoutItem(books, "0") as typeof books).length, 1);
  const added = withNewItem(books, "item_3") as Array<Record<string, unknown>>;
  assert.deepEqual(added[2], { id: "item_3", title: "", mood: "", price: 0 });
  const obj = withNewItem({ chen: { mood: 3 } }, "item_2") as Record<string, unknown>;
  assert.deepEqual(obj.item_2, { mood: 0 });
});

const rep: Variable = { id: "reputation", name: "Reputation", type: "number", defaultValue: 0, min: 0, max: 100 };
const reaction = (id: string, then: Reaction["then"], extra: Partial<Reaction> = {}): Reaction => ({
  id, name: id, when: { eventType: "action:give_book" }, conditions: [], conditionLogic: "all", then, priority: 0, enabled: true, ...extra,
});

test("a number knows what moves it and where it is checked", () => {
  const world = {
    rules: [],
    reactions: [
      reaction("right-book", [{ type: "set", path: "reputation", operation: "add", value: 6 }]),
      reaction("wrong-book", [{ type: "set", path: "reputation", operation: "subtract", value: 2 }], { chance: 50 }),
      reaction("ending", [{ type: "set", path: "ended", value: true }], { conditions: [{ variableId: "reputation", operator: "gte", value: 80 }] }),
      reaction("off", [{ type: "set", path: "reputation", operation: "add", value: 99 }], { enabled: false }),
    ],
    worldbooks: [],
  };
  const { movers, marks } = numberFacts(world, rep);
  assert.deepEqual(movers.map((m) => [m.name, m.delta, m.chance]), [["right-book", 6, undefined], ["wrong-book", -2, 50]]);
  assert.deepEqual(marks.map((m) => [m.value, m.label]), [[80, "ending"]]);
  assert.equal(targetFor(0, 6, rep, marks), 100);
  assert.equal(stepsToReach(0, 100, 6), 17);
  assert.equal(stepsToReach(0, 100, -2), null);
  assert.deepEqual(scaleDomain(rep, marks, movers), [0, 100]);
});

test("the curve stops at the end of the range", () => {
  assert.deepEqual(runOf(0, 40, 0, 100), [0, 40, 80, 100, 100]);
  assert.deepEqual(runOf(10, -5, 0, 100), [10, 5, 0, 0]);
});

test("without a range the scale still shows the start and every mark", () => {
  const plain: Variable = { id: "trust", name: "Trust", type: "number", defaultValue: 20 };
  assert.deepEqual(scaleDomain(plain, [{ value: 50, label: "x", op: "gte" }], []), [0, 50]);
  assert.deepEqual(scaleDomain({ ...plain, defaultValue: 0 }, [], [{ key: "k", name: "k", delta: 3 }]), [0, 30]);
});

test("the AI's amount is read from the rule sentence and written back into it", () => {
  const text = "Starts at 0, max 100. When the book fits, add 8. If it misses, leave unchanged. At 30: gifts. Never subtract reputation.";
  const found = ruleAmounts(text);
  assert.deepEqual(found.map((a) => a.delta), [8]);
  const next = withRuleAmount(text, found[0]!, 8, 12);
  assert.ok(next?.includes("add 12."));
  assert.equal(withRuleAmount(text.replace("add 8", "add 9"), found[0]!, 8, 12), null);
  assert.deepEqual(ruleAmounts("答对加 5，答错扣3，增加10").map((a) => a.delta), [5, -3, 10]);
  assert.deepEqual(ruleAmounts("between 0-100, lose 2 per night").map((a) => a.delta), [-2]);
});

test("a state:crossed behaviour marks its threshold", () => {
  const world = {
    rules: [],
    reactions: [reaction("milestone 30", [], { when: { eventType: "state:crossed", match: { variableId: { operator: "eq", value: "reputation" }, threshold: { operator: "eq", value: 30 }, direction: { operator: "eq", value: "rises-above" } } } })],
    worldbooks: [],
  };
  assert.deepEqual(numberFacts(world as never, rep).marks.map((m) => [m.value, m.op]), [[30, "gte"]]);
});

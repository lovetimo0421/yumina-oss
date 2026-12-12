import assert from "node:assert/strict";
import { test } from "node:test";
import { describeChanges, screenText } from "./world-update-draft.js";

test("the change list shows what players can notice and hides interface code", () => {
  const text = describeChanges([
    { kind: "entry", op: "added", id: "e1", name: "Chapter 3", fields: [{ field: "content", before: "", after: "The tower opens." }] },
    { kind: "variable", op: "modified", id: "v1", name: "gold", fields: [{ field: "defaultValue", before: "10", after: "50" }] },
    { kind: "audio", op: "removed", id: "a1", name: "old theme", fields: [{ field: "name", before: "old theme", after: "" }] },
    { kind: "customUI", op: "modified", id: "ui", name: "index.tsx", fields: [{ field: "code", before: "a", after: "SECRET_CODE" }] },
  ]);
  assert.match(text, /added Entry "Chapter 3"\n {4}content: The tower opens\./);
  assert.match(text, /modified Variable "gold"\n {4}defaultValue: 10 → 50/);
  assert.match(text, /removed Audio track "old theme"\n {4}name was: old theme/);
  assert.match(text, /modified Interface code "index\.tsx"/);
  assert.doesNotMatch(text, /SECRET_CODE/);
});

test("a long change list is cut and says how much was left out", () => {
  const changes = Array.from({ length: 200 }, (_, i) => ({
    kind: "entry" as const, op: "added" as const, id: `e${i}`, name: `Entry ${i}`,
    fields: [{ field: "content", before: "", after: "x".repeat(1000) }],
  }));
  const text = describeChanges(changes);
  assert.ok(text.length < 15_500);
  assert.match(text, /\(\d+ more changes not shown\)$/);
  assert.ok(!text.includes("x".repeat(500)), "each field is clipped");
});

test("an interface change names the text that came on or left the screen, not the code", () => {
  const before = `export default function App() {
  return <div className="flex gap-2 p-4"><h1>酒馆</h1><button onClick={go}>Start</button><span>{"Talk to the bartender"}</span></div>;
}`;
  const after = `export default function App() {
  var label = api.isStreaming ? "Waiting for the bartender…" : "Talk to the bartender";
  return <div className="flex gap-3 p-4 rounded-xl"><h1>酒馆</h1><button onClick={go}>Start</button><button onClick={lobby}>联机大厅</button><span>{label}</span></div>;
}`;
  assert.deepEqual([...screenText(after)].sort(), ["Start", "Talk to the bartender", "Waiting for the bartender…", "联机大厅", "酒馆"].sort());
  const text = describeChanges([{ kind: "customUI", op: "modified", id: "app.tsx", name: "app.tsx", fields: [{ field: "app.tsx", before, after }] }] as never);
  assert.match(text, /new text on screen: .*"联机大厅"/);
  assert.match(text, /"Waiting for the bartender…"/);
  assert.doesNotMatch(text, /rounded-xl|flex gap/);
  const restyle = describeChanges([{ kind: "customUI", op: "modified", id: "app.tsx", name: "app.tsx", fields: [{ field: "app.tsx", before, after: before.replace("gap-2", "gap-4") }] }] as never);
  assert.match(restyle, /code only/);
});

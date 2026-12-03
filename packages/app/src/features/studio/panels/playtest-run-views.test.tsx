import assert from "node:assert/strict";
import test from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import type { GameState, WorldDefinition } from "@yumina/engine";
import zh from "../../../locales/zh/editor.json";
import { FiredView, LoreView, ValuesView } from "./playtest-run-views";
import { explainLore } from "../lib/lore-explain";
import type { RuleRow } from "../lib/turn-explain";

const i18n = createInstance();
await i18n.init({ lng: "zh", resources: { zh: { editor: zh } } });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const render = (node: (props: any) => ReactNode, props: Record<string, unknown>) =>
  renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(node, props)));

const state = { variables: { rep: 12 }, turnCount: 2, ruleState: { toggledEntries: {} } } as unknown as GameState;
const world = {
  variables: [{ id: "rep", name: "声望", type: "number", defaultValue: 0 }],
  entries: [
    { id: "inn", name: "酒馆", content: "", role: "lore", alwaysSend: false, keywords: ["酒馆"], conditions: [], conditionLogic: "all", enabled: true, position: 0, section: "system-presets" },
    { id: "vip", name: "贵宾室", content: "", role: "lore", alwaysSend: false, keywords: [], conditions: [{ variableId: "rep", operator: "gte", value: 30 }], conditionLogic: "all", enabled: true, position: 0, section: "system-presets" },
  ],
  reactions: [{ id: "r1", name: "成名", when: { eventType: "turn:complete" }, conditions: [], conditionLogic: "all", then: [], priority: 0, enabled: true }],
} as unknown as WorldDefinition;

test("设定 lists what was sent and why, and what was not", () => {
  const lore = explainLore(world, ["inn"], state, ["去酒馆"]);
  const html = render(LoreView, { world, lore, state, hasTurns: true });
  assert.match(html, /发了 · 1/);
  assert.match(html, /说到了「酒馆」/);
  assert.match(html, /没发 · 1/);
  assert.match(html, /声望 ≥ 30（现在 12）/, "the unmet condition and the value it compared");
  assert.match(html, /data-playtest-locate="entry:vip"/);
});

test("empty tabs say what to do", () => {
  assert.match(render(LoreView, { world, lore: null, state: null, hasTurns: false }), /发一句话，看哪些设定发给了 AI/);
  assert.match(render(FiredView, { world: { ...world, reactions: [] }, rows: [], turnRules: [], state: null, hasTurns: true, variableName: String, onPick: () => {} }), /还没有行为/);
  assert.match(render(ValuesView, { variables: [], values: {}, latest: null, log: [] }), /还没有数值/);
});

test("触发 shows a behavior that did not fire with the condition that held it", () => {
  const rule: RuleRow = { id: "r1", name: "成名", status: { kind: "unmet" }, progress: null, failing: [{ variableId: "rep", operator: "gte", value: 30 }] };
  const html = render(FiredView, { world, rows: [], turnRules: [rule], state, hasTurns: true, variableName: String, onPick: () => {} });
  assert.match(html, /成名/);
  assert.match(html, /没触发/);
  assert.match(html, /声望 ≥ 30（现在 12）/);
  assert.match(html, /data-playtest-locate="reaction:r1"/);
});

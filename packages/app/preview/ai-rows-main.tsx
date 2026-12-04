/** Development-only harness: the canvas's real AI block, drawn from real cards through placeAis. No account or API. */
import { useState } from "react";
import { createRoot } from "react-dom/client";
import "./preview.css";
import i18n from "@/lib/i18n";
import type { WorldDefinition } from "@yumina/engine";
import { AisBody, type BlockNodeData } from "@/features/studio/panels/blueprint/block-node";
import { placeAis } from "@/features/studio/panels/blueprint/place-ais";
import { AiFrameForm } from "@/features/studio/panels/blueprint/inspector";
import { useEditorStore } from "@/stores/editor";

const entry = (id: string, content: string, worldbookId?: string) => ({
  id, name: id, content, role: "character", section: "system-presets", position: 0, alwaysSend: true, keywords: [], conditions: [],
  conditionLogic: "all", enabled: true, ...(worldbookId ? { worldbookId } : {}),
});
const base = {
  id: "w", version: "21.0.0", description: "", author: "", variables: [], rules: [], reactions: [], components: [], audioTracks: [], settings: {},
};
/** A card with only its story AI: what most cards are. */
const simple = { ...base, name: "A quiet letter", entries: [entry("e1", "You are the narrator.")] } as unknown as WorldDefinition;
/** A card that has grown: two voices, three behind the scenes, one on a button, one written in the code. */
const grown = {
  ...base, name: "Mushroom Tavern",
  entries: [entry("e1", "A tavern run by Yumina, a talking mushroom."), entry("e2", "You are Yumina.", "yumina"), entry("e3", "You tell fortunes.", "fortune")],
  variables: [{ id: "lucky", name: "Lucky Number", type: "number", defaultValue: 0 }],
  worldbooks: [
    { id: "yumina", name: "Yumina", activation: { mode: "always" }, host: "card", order: 0, station: { kind: "narrator" } },
    { id: "books", name: "Bookkeeper", activation: { mode: "always" }, host: "card", order: 1, station: { kind: "worker", trigger: { on: "turns", every: 5 }, task: "Keep the tavern's ledger.", inputs: [{ kind: "transcript", from: "core", limit: 10 }] } },
    { id: "cellar", name: "Cellar Expedition", activation: { mode: "manual" }, order: 2 },
    { id: "chron", name: "Chronicler", activation: { mode: "always" }, host: "card", order: 3, station: { kind: "worker", trigger: { on: "module-closed", from: "cellar" }, task: "Write three lines on what happened in the cellar.", inputs: [{ kind: "transcript", from: "cellar", limit: 20 }] } },
    { id: "fortune", name: "Fortune Mushroom", activation: { mode: "always" }, host: "card", order: 4, station: { kind: "worker", trigger: { on: "ui" }, task: "Tell the player's fortune.", output: [{ name: "fortune", type: "choice", options: ["Great luck", "Good luck"], to: { kind: "say" } }, { name: "number", type: "number", min: 1, max: 9, to: { kind: "variable", variableId: "lucky" } }] } },
  ],
  rootComponent: { id: "r", name: "r", entryFile: "index.tsx", updatedAt: "2026-12-02T00:00:00.000Z", files: {
    "index.tsx": "export default function App(){ return <Chat /> }",
    "dice.tsx": "export function roll(api, n){ return api.ai.complete({ messages: [{ role: 'system', content: 'Decide if the roll succeeds.' }, { role: 'user', content: String(n) }], includeLorebook: 'matched' }); }",
  } },
} as unknown as WorldDefinition;

function Block({ world, title, ran }: { world: WorldDefinition; title: string; ran?: string[] }) {
  const t = i18n.getFixedT(null, "editor") as unknown as Parameters<typeof placeAis>[2];
  const [openKey, setOpenKey] = useState<string | null>(null);
  const ais = placeAis(world, undefined, t);
  const data = { readOnly: true, ais: { ...ais, ...(ran ? { ran: new Set(ran) } : {}), openKey, onToggle: (key: string) => setOpenKey((k) => (k === key ? null : key)) } } as unknown as BlockNodeData;
  return (
    <div style={{ width: 590 }}>
      <div className="mb-2 text-[12px] font-semibold text-muted-foreground">{title}</div>
      <div className="overflow-hidden rounded-lg border border-white/10 bg-[#14161f]"><AisBody data={data} /></div>
    </div>
  );
}

/** The side panel of one AI, as the canvas opens it: the real form over the same card. */
function Panel({ id, title }: { id: string; title: string }) {
  return (
    <div style={{ width: 340 }}>
      <div className="mb-2 text-[12px] font-semibold text-muted-foreground">{title}</div>
      <div className="rounded-lg border border-white/10 bg-[#14161f] p-3"><AiFrameForm worldbookId={id} /></div>
    </div>
  );
}

void i18n.loadNamespaces("editor").then(() => {
  useEditorStore.setState({ worldDraft: grown });
  const which = new URLSearchParams(location.search).get("panel");
  createRoot(document.getElementById("root")!).render(
    <div className="dark min-h-screen bg-[#0e1016] p-10 text-foreground" style={{ display: "flex", gap: 48, alignItems: "flex-start" }}>
      {new URLSearchParams(location.search).get("ran") ? (<>
        <Block world={grown} title="Before: after a playtest turn" />
        <Block world={grown} title="After: the AI that answered last" ran={["yumina"]} />
      </>) : which ? (<>
        <Block world={grown} title="A card with seven AIs" />
        <Panel id={which} title="Its side panel" />
      </>) : (<>
        <Block world={simple} title="A card with only its story AI" />
        <Block world={grown} title="A card with seven AIs" />
      </>)}
    </div>,
  );
});

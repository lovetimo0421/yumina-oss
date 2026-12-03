import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { act, createElement, type ComponentType, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { transform } from "sucrase";
import { copyPersonaProfile, type PersonaProfile } from "@/lib/persona-profile";

test("choosing an inactive profile copies only its roleplay fields with a read request", async () => {
  const dom = new JSDOM('<div id="root"></div>');
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const original = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const requests: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    requests.push(`${init?.method ?? "GET"} ${url}`);
    return Response.json({ data: [{ id: "B", name: "Alex", note: "my private label", backstory: "Pilot", isActive: false }] });
  };
  const shell = ({ children }: { children: ReactNode }) => createElement("div", null, children);
  const modules: Record<string, unknown> = {
    "react-i18next": { useTranslation: () => ({ t: (key: string) => key }) },
    "@/components/ui/dialog": { Dialog: shell, DialogTitle: shell, DialogContent: shell },
    "@/lib/persona-profile": { copyPersonaProfile },
  };
  const require = createRequire(import.meta.url);
  const module = { exports: {} as { PersonaImportDialog: ComponentType<{onFinish: (profile: PersonaProfile | null) => void}> } };
  const source = readFileSync(new URL("./persona-import-dialog.tsx", import.meta.url), "utf8").replaceAll("import.meta.env.VITE_API_URL", '""');
  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    new Function("require", "module", "exports", transform(source, { transforms: ["typescript", "jsx", "imports"], jsxRuntime: "automatic" }).code)(
      (id: string) => modules[id] ?? require(id), module, module.exports);
    let copied;
    await act(async () => root.render(createElement(module.exports.PersonaImportDialog, { onFinish: value => { copied = value; } })));
    await act(async () => dom.window.document.querySelector("button")!.click());
    assert.deepEqual(copied, { name: "Alex", appearance: "", personality: "", backstory: "Pilot" });
    assert.deepEqual(requests, ["GET /api/personas"]);
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    for (const [key, desc] of original) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  }
});

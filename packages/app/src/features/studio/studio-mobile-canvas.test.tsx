import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React, { act } from "react";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { LearningWorkspaceProvider, useLearningWorkspace } from "./learn/learning-workspace";

test("phone canvas is opt-in, can return to phone pages, and follows resizing without losing the choice", async () => {
  const dom = new JSDOM('<div id="root"></div>');
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  let phone = true;
  const resizeListeners = new Set<() => void>();
  dom.window.matchMedia = (() => ({ get matches() { return phone; }, addEventListener: (_event: string, fn: () => void) => resizeListeners.add(fn), removeEventListener: (_event: string, fn: () => void) => resizeListeners.delete(fn) })) as unknown as typeof window.matchMedia;
  // Exercise the actual responsive shell and its effects, isolating the large
  // editor renderers (the real canvas/dock behavior has its own stage tests).
  const source = ts.createSourceFile("studio-shell.tsx", readFileSync(new URL("./studio-shell.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const printer = ts.createPrinter();
  const selected = source.statements.filter(node => ts.isFunctionDeclaration(node) && ["useIsMobileStudio", "StudioShell", "useStreamBaseProbe"].includes(node.name?.text ?? ""));
  const code = ts.transpileModule(selected.map(node => printer.printNode(ts.EmitHint.Unspecified, node, source)).join("\n"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 } }).outputText;
  const output = { exports: {} as { StudioShell: React.ComponentType } };
  let guideCanvas = false;
  const Phone = ({ onOpenCanvas }: { onOpenCanvas: () => void }) => <button data-phone onClick={onOpenCanvas}>Canvas · Beta</button>;
  const Canvas = ({ onReturnToPhone }: { onReturnToPhone?: () => void }) => <div data-canvas><button onClick={onReturnToPhone}>Phone editor</button></div>;
  const Guide = () => { guideCanvas = !!useLearningWorkspace().canvasOnPhone; return null; };
  new Function("React", "useState", "useEffect", "MobileStudioShell", "StudioDesktopShell", "LearningWorkspaceProvider", "StudioLearningCenter", "probeStreamBase", "exports", code)(React, React.useState, React.useEffect, Phone, Canvas, LearningWorkspaceProvider, Guide, async () => {}, output.exports);
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.getElementById("root")!);
  try {
    await act(async () => root.render(<output.exports.StudioShell />));
    assert.ok(document.querySelector("[data-phone]"));
    assert.equal(document.querySelector("[data-canvas]"), null);
    await act(async () => document.querySelector<HTMLButtonElement>("[data-phone]")!.click());
    assert.ok(document.querySelector("[data-canvas]"));
    assert.equal(guideCanvas, true);
    await act(async () => { phone = false; resizeListeners.forEach(fn => fn()); });
    assert.ok(document.querySelector("[data-canvas]"));
    assert.equal(guideCanvas, false, "wide screens use the ordinary canvas guide");
    await act(async () => { phone = true; resizeListeners.forEach(fn => fn()); });
    assert.equal(guideCanvas, true, "rotating back keeps the explicit canvas choice");
    await act(async () => document.querySelector<HTMLButtonElement>("[data-canvas] button")!.click());
    assert.ok(document.querySelector("[data-phone]"));
    assert.equal(guideCanvas, false);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, value] of previous) { if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key); }
  }
});

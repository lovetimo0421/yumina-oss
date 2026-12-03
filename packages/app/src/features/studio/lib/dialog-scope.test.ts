import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { STUDIO_DIALOG_TAG, STUDIO_MAKING_TAG, tagIn } from "./dialog-scope";

test("the Studio's dialog tag lands on exactly what the dialog styles used to select", () => {
  const { document } = new JSDOM(`<body>
    <div id="board"><div class="react-flow"><div id="node" class="border">a node</div></div></div>
    <div role="dialog" id="radix">sheet</div>
    <div role="dialog" id="picker" data-lora-picker>not a sheet</div>
    <div role="alertdialog" id="alert">sure?</div>
    <div class="absolute inset-0 modal-backdrop"></div><div id="beside" class="relative">hand-made modal</div>
    <div class="fixed inset-0 modal-backdrop"><div id="inside">inside</div></div>
    <div class="studio-dlg" id="own">own</div>
    <div role="dialog" id="full" class="inset-0">full screen</div>
    <div class="generation-dialog atelier" id="atelier">make</div><div class="generation-dialog" id="plain-gen">plain</div>
  </body>`).window;
  tagIn(document.body);
  const tagged = (id: string) => document.getElementById(id)!.classList.contains(STUDIO_DIALOG_TAG);
  for (const id of ["radix", "alert", "beside", "inside", "own"]) assert.ok(tagged(id), id);
  for (const id of ["node", "picker", "full"]) assert.ok(!tagged(id), id);
  assert.ok(document.getElementById("atelier")!.classList.contains(STUDIO_MAKING_TAG));
  assert.ok(!document.getElementById("plain-gen")!.classList.contains(STUDIO_MAKING_TAG));
});

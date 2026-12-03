import { test } from "node:test";
import assert from "node:assert/strict";
import { describeTutorialSamples, tutorialSampleEntries } from "./tutorial-samples.js";

test("the tutorial's untouched sample is named to the build, in any interface language", () => {
  const entries = [
    { id: "e1", name: "Yumina", content: "你扮演 Yumina，一只会说话的小蘑菇，爱笑，话不多。用一两句短话回应玩家，别替玩家做决定。" },
    { id: "e2", name: "World", content: "A convenience store at night." },
    { id: "e3", name: "Yumina", content: "You play Yumina, a small talking mushroom who smiles a lot and says little.  Answer the player in one or two short lines, and never decide for them.\n" },
  ];
  assert.deepEqual(tutorialSampleEntries(entries).map((e) => e.id), ["e1", "e3"]);
  const block = describeTutorialSamples(entries);
  assert.match(block, /<tutorial-samples>/);
  assert.match(block, /\(e1\)/);
  assert.doesNotMatch(block, /\(e2\)/);
});

test("a sample the creator rewrote is theirs, and a card without one says nothing", () => {
  assert.equal(describeTutorialSamples([{ id: "e1", name: "Yumina", content: "你扮演 Yumina，一只会说话的小蘑菇，在便利店打工。" }]), "");
  assert.equal(describeTutorialSamples([]), "");
  assert.equal(describeTutorialSamples(undefined), "");
});

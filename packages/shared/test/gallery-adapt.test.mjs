import assert from "node:assert/strict";
import test from "node:test";
import { adaptGalleryFiles, compileRootComponent, hashRootFiles } from "../dist/card-code.js";

const SOURCE = `const KEY = "oncin:gallery:v2:";
const oswGalleryEmptyData = { items: [] };
function oswNormalizeGalleryPayload(x) { return x; }
function oswUseGalleryStore(api) {
  return null;
}
export default function App() { return oswUseGalleryStore(null); }
`;

test("the gallery hook is inserted once, and other sources are left alone", () => {
  const files = { "index.tsx": SOURCE, "other.ts": "export const x = 1;" };
  const once = adaptGalleryFiles(files);
  assert.notEqual(once, files);
  assert.ok(once["index.tsx"].includes("api.__useLegacyGallery"));
  assert.equal(once["other.ts"], files["other.ts"]);
  assert.equal(adaptGalleryFiles(once), once);
  const plain = { "index.tsx": "export default () => null;" };
  assert.equal(adaptGalleryFiles(plain), plain);
});

test("the adapted source compiles", () => {
  const adapted = adaptGalleryFiles({ "index.tsx": SOURCE });
  const compiled = compileRootComponent("index.tsx", adapted);
  assert.ok(compiled && compiled.code.includes("__useLegacyGallery"));
  assert.notEqual(compiled.filesHash, hashRootFiles("index.tsx", { "index.tsx": SOURCE }));
});

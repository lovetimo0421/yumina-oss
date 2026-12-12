import test from "node:test";
import assert from "node:assert/strict";
import { minifyCardCode } from "./minify.js";

const run = (body: string, scope: Record<string, unknown>) =>
  new Function(...Object.keys(scope), body)(...Object.values(scope));

test("a single-file card keeps working, without its comments or local names", async () => {
  const code = `// the secret engine\nconst SECRET_TABLE = [1, 2, 3];\nexport default function App() {\n  const total = SECRET_TABLE.reduce((a, b) => a + b, 0);\n  return React.createElement("div", null, "total " + total);\n}\n`;
  const body = await minifyCardCode(code);
  assert.equal(body.includes("secret engine"), false);
  assert.equal(body.includes("SECRET_TABLE"), false);
  const App = run(body, { React: { createElement: (_t: string, _p: unknown, text: string) => text } }) as () => string;
  assert.equal(App(), "total 6");
});

test("a bundled card (module wrapper and its own return) keeps working", async () => {
  const code = `var __mod_app_0 = (function() {\n  var __exports = {};\n  // helper\n  function helperName(x) { return x * 2; }\n  function App() { return useYumina().n + helperName(2); }\n  __exports.default = App;\n  return __exports;\n})();\nvar App0 = __mod_app_0.default;\nfunction App() { return React.createElement(App0); }\n\nreturn typeof exports !== 'undefined' && exports.default ? exports.default\n  : typeof module !== 'undefined' && module.exports && module.exports.default ? module.exports.default\n  : App;\n`;
  const body = await minifyCardCode(code);
  assert.equal(body.includes("helperName"), false);
  const App = run(body, { React: { createElement: (C: () => number) => C() }, useYumina: () => ({ n: 1 }) }) as () => number;
  assert.equal(App(), 5);
});

test("text inside strings is kept as written", async () => {
  const body = await minifyCardCode(`export default function App() { return "export default 你好 // not a comment"; }`);
  const App = run(body, {}) as () => string;
  assert.equal(App(), "export default 你好 // not a comment");
});

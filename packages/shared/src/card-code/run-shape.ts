/**
 * The shape a card's compiled code runs in: ES module syntax stripped (new
 * Function() has none) and a final return of its default export. The app's
 * component builder runs exactly this body; the server shapes a kept
 * interface the same way before minifying it, so the result needs nothing
 * more from the browser.
 */
import { replaceInCode } from "./code-mask.js";

/** Strip ES module syntax (not supported by new Function()) from compiled
 *  card code. Matches inside strings and comments are left alone, so a card's
 *  own text that reads "export default …" or "import … from" survives intact
 *  (see @yumina/shared code-mask). */
export function stripModuleSyntax(transformedCode: string): { code: string; defaultExportName: string | null } {
  let strippedCode = transformedCode;

  // 0. Strip import statements (multi-file root components have inter-file imports)
  strippedCode = replaceInCode(strippedCode, /import\s+.*?\s+from\s+['"][^'"]+['"]\s*;?/g, "");
  strippedCode = replaceInCode(strippedCode, /import\s+['"][^'"]+['"]\s*;?/g, "");

  // 1. Named function export: export default function Foo(...) → capture name
  let defaultExportName: string | null = null;
  strippedCode = replaceInCode(
    strippedCode,
    /export\s+default\s+function\s+(\w+)/,
    (_, name: string) => {
      defaultExportName = name;
      return `function ${name}`;
    }
  );

  // 2. Any remaining export default <expr> → assign to temp var
  if (!defaultExportName) {
    strippedCode = replaceInCode(
      strippedCode,
      /export\s+default\s+/,
      "var __yumina_default__ = "
    );
  }

  // 3. Strip named exports: export { Foo, Bar }
  strippedCode = replaceInCode(strippedCode, /export\s*\{[^}]*\}\s*;?/g, "");

  // 4. Strip named function/const/let/var exports: export function X → function X
  strippedCode = replaceInCode(strippedCode, /export\s+function\s+/g, "function ");
  strippedCode = replaceInCode(strippedCode, /export\s+(const|let|var)\s+/g, "$1 ");

  return { code: strippedCode, defaultExportName };
}

/** The body `new Function(...)` runs for this compiled code: its own code,
 *  then a return of the default export. */
export function cardCodeBody(transformedCode: string): string {
  const { code: strippedCode, defaultExportName } = stripModuleSyntax(transformedCode);

  const fallback = defaultExportName
    ? defaultExportName
    : "typeof __yumina_default__ !== 'undefined' ? __yumina_default__ : null";

  return `
    ${strippedCode}
    return typeof exports !== 'undefined' && exports.default
      ? exports.default
      : typeof module !== 'undefined' && module.exports && module.exports.default
        ? module.exports.default
        : ${fallback};
  `;
}

/**
 * An interface its author keeps from others (lib/sealed-entries.ts) reaches
 * players as compiled code, which the browser must have to run it. Sucrase's
 * output is the source with its types and JSX rewritten, comments and names
 * included, so a kept interface goes out minified as well: comments gone,
 * local names shortened, the way any website ships its code.
 *
 * The code is first given the exact shape the app runs it in (cardCodeBody:
 * module syntax stripped, a final return of its default export), then wrapped
 * in a function so the minifier may rename what is local to it. What the app
 * passes in (React, useYumina, the chat components, exports, module) is never
 * declared here, so those names are left as they are.
 */
import { transform } from "esbuild";
import { cardCodeBody } from "@yumina/shared";

const WRAPPER = "__yumina_card__";

export async function minifyCardCode(code: string): Promise<string> {
  const wrapped = `function ${WRAPPER}(){\n${cardCodeBody(code)}\n}`;
  const out = await transform(wrapped, { loader: "js", minify: true, legalComments: "none", charset: "utf8" });
  const text = out.code.trim();
  const open = text.indexOf("{");
  const close = text.lastIndexOf("}");
  if (!text.startsWith(`function ${WRAPPER}(`) || open < 0 || close <= open) {
    throw new Error("minified card code lost its wrapper");
  }
  const body = text.slice(open + 1, close);
  // The app runs it with new Function(); a body it cannot parse never ships.
  new Function(body);
  return body;
}

import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

/** The face tracker's files, served from our own origin (src/lib/face-drive.ts loads them when a creator or player
 *  turns the camera on): the pinned @mediapipe/tasks-vision WASM and loader from node_modules, and the model from
 *  vendor/mediapipe. Built into dist under a versioned /assets/ folder (edge-cached, never overwritten in place);
 *  served straight from disk by the dev server. Nothing comes from a CDN. */
export const MEDIAPIPE_VERSION = "0.10.14";
export const MEDIAPIPE_DIR = `assets/mediapipe-${MEDIAPIPE_VERSION}`;

export function mediapipeAssets(root: string): Plugin {
  const pkgDir = path.join(root, "node_modules/@mediapipe/tasks-vision");
  const files: Record<string, string> = {
    "vision_wasm_internal.js": path.join(pkgDir, "wasm/vision_wasm_internal.js"),
    "vision_wasm_internal.wasm": path.join(pkgDir, "wasm/vision_wasm_internal.wasm"),
    "face_landmarker.task": path.join(root, "vendor/mediapipe/face_landmarker.task"),
  };
  const check = () => {
    const v = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8")).version;
    if (v !== MEDIAPIPE_VERSION) throw new Error(`mediapipe-assets: @mediapipe/tasks-vision is ${v}, the folder says ${MEDIAPIPE_VERSION}; change both together`);
    for (const f of Object.values(files)) if (!fs.existsSync(f)) throw new Error(`mediapipe-assets: missing ${f}`);
  };
  const TYPES: Record<string, string> = { ".js": "text/javascript", ".wasm": "application/wasm", ".task": "application/octet-stream" };
  return {
    name: "yumina:mediapipe-assets",
    configureServer(server) {
      check();
      server.middlewares.use((req, res, next) => {
        const u = (req.url ?? "").split("?")[0]!;
        const prefix = `/${MEDIAPIPE_DIR}/`;
        if (!u.startsWith(prefix)) return next();
        const f = files[u.slice(prefix.length)];
        if (!f) return next();
        res.setHeader("Content-Type", TYPES[path.extname(f)] ?? "application/octet-stream");
        fs.createReadStream(f).pipe(res);
      });
    },
    generateBundle() {
      if (this.environment && this.environment.name !== "client") return;
      check();
      for (const [name, f] of Object.entries(files)) this.emitFile({ type: "asset", fileName: `${MEDIAPIPE_DIR}/${name}`, source: fs.readFileSync(f) });
    },
  };
}

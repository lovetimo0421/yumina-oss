#!/usr/bin/env node
// Writes a brotli copy (<file>.br) beside every hashed .js and .css in the built app, so the server can hand
// a phone the smaller file as it is instead of gzipping the big one on each request (see `precompressed` on
// serveStatic in packages/server/src/index.ts). The plain files stay: they answer clients without brotli and
// are what the on-the-fly gzip reads.
//
// Run it LAST, after anything that rewrites the built files (the Dockerfile's source-map step adds a line to
// every chunk): a .br made earlier would serve the old bytes.
//
//   node packages/app/scripts/precompress-assets.mjs [dir]     (default: packages/app/dist/assets)
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const brotli = promisify(zlib.brotliCompress);
const dir = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "../dist/assets"));
// hono's compress() leaves anything under 1 kB alone as well: the saving is smaller than the headers.
const MIN_BYTES = 1024;

if (!fs.existsSync(dir)) {
  console.error(`precompress: ${dir} does not exist (build the app first)`);
  process.exit(1);
}

const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile() && /\.(js|css)$/.test(entry.name))
  .map(entry => path.join(entry.parentPath ?? entry.path, entry.name));

let raw = 0, packed = 0, written = 0;
async function compress(file) {
  const source = await fs.promises.readFile(file);
  if (source.length < MIN_BYTES) return;
  const out = await brotli(source, { params: {
    [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY,
    [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
    [zlib.constants.BROTLI_PARAM_SIZE_HINT]: source.length,
  } });
  if (out.length >= source.length) return;
  await fs.promises.writeFile(`${file}.br`, out);
  raw += source.length; packed += out.length; written++;
}

// zlib runs on libuv's pool of four threads; more in flight only holds more files in memory.
const queue = [...files];
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let file = queue.pop(); file; file = queue.pop()) await compress(file);
}));

const mb = bytes => (bytes / 1048576).toFixed(1);
console.log(`precompress: ${written} of ${files.length} files, ${mb(raw)} MB -> ${mb(packed)} MB brotli in ${path.relative(process.cwd(), dir) || "."}`);

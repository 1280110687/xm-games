import { readFile, readdir, writeFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { join, sep } from "node:path"

// SSR HTML cannot enumerate import() boundaries or the worker's bootstrap graph.
// A changed imported script also triggers the browser's service worker update check.
const root = fileURLToPath(new URL("../", import.meta.url))
const id = (await readFile(join(root, ".next/BUILD_ID"), "utf8")).trim()
const chunks = (await readdir(join(root, ".next/static/chunks"), { recursive: true }))
  .filter(file => /\.(js|css)$/.test(file))
  .map(file => "/_next/static/chunks/" + file.split(sep).map(encodeURIComponent).join("/"))
  .sort()

if (!id || !chunks.some(path => path.endsWith(".js"))) throw new Error("Missing Next production assets")
await writeFile(join(root, "public/offline-build.js"),
  "self.XM_OFFLINE_BUILD = " + JSON.stringify({ id, chunks }) + "\n")
console.log("Offline Next assets:", chunks.length)

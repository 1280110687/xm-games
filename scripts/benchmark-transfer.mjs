import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createRequire } from "node:module"
import { deepStrictEqual } from "node:assert"
import ts from "typescript"

const baseline = "18e61c2b38bc53a690a980959bece0bdf36ce1ef"
const root = mkdtempSync(join(tmpdir(), "xm-transfer-"))
const require = createRequire(import.meta.url)

function load(version) {
  const dir = join(root, version)
  mkdirSync(join(dir, "transfer"), { recursive: true })
  for (const name of ["types", "storage", "transfer/model"]) {
    const file = `features/anime-tracker/${name}.ts`
    const source = version === baseline
      ? execFileSync("git", ["show", `${baseline}:${file}`], { encoding: "utf8" })
      : readFileSync(file, "utf8")
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    })
    writeFileSync(join(dir, name + ".js"), outputText)
  }
  return require(join(dir, "transfer/model.js"))
}

function measure(run) {
  const start = performance.now()
  run()
  return performance.now() - start
}

function compare(label, before, after) {
  deepStrictEqual(after(), before())
  for (let i = 0; i < 3; i++) { before(); after() }
  const a = [], b = []
  for (let i = 0; i < 15; i++) {
    if (i % 2) a.push(measure(before))
    b.push(measure(after))
    if (!(i % 2)) a.push(measure(before))
  }
  const median = values => values.sort((x, y) => x - y)[7]
  console.log(label, median(a).toFixed(3), median(b).toFixed(3), (median(a) / median(b)).toFixed(1) + "x")
}

try {
  const old = load(baseline)
  const current = load("current")
  const local = Array.from({ length: 500 }, (_, i) => ({
    id: String(i), title: "剧集 " + i, currentEpisode: 1, totalEpisodes: 12,
    type: "drama", status: "watching", rating: null, imageUrl: "", notes: "",
    addedAt: 1, updatedAt: 2,
  }))
  console.log(process.version, "500 x 500, median ms", baseline.slice(0, 7), "current", "speedup")
  for (const [label, records] of [
    ["new", local.map(r => ({ ...r, id: "i" + r.id, title: "新剧 " + r.id }))],
    ["mixed", local.map((r, i) => i % 2 ? r : { ...r, id: "i" + r.id, title: i % 4 ? r.title : "新剧 " + r.id })],
    ["same-id", local],
  ]) {
    const { records: incoming } = current.createTransferPayload(structuredClone(records))
    compare(label + "/preview", () => old.previewTransfer(local, incoming), () => current.previewTransfer(local, incoming))
    compare(label + "/merge", () => old.mergeTransfer(local, incoming, {}, String), () => current.mergeTransfer(local, incoming, {}, String))
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}

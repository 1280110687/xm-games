import fc from "fast-check"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import { describe, expect, it, vi } from "vitest"

function worker(cached?: Response, network = new Response("network")) {
  const put = vi.fn(async (_request, response: Response) => {
    if (response.status === 206) throw new TypeError("Response is a 206 partial")
  })
  const fetch = vi.fn(async () => network)
  const handlers: Record<string, (event: unknown) => void> = {}
  const context = {
    Request, Response, Headers, URL, Blob, AbortController, setTimeout, clearTimeout,
    importScripts: vi.fn(),
    fetch,
    caches: { open: async () => ({ match: async () => cached ? Object.defineProperty(cached.clone(), 'url', { value: cached.url }) : undefined, put }) },
    self: { XM_OFFLINE_BUILD: { id: "test", chunks: [] }, location: { origin: "https://host.test" }, addEventListener: (name: string, handler: (event: unknown) => void) => { handlers[name] = handler } },
  }
  runInNewContext(readFileSync("public/sw.js", "utf8"), context)
  return {
    fetch, put,
    request(range?: string, pathname = "/theme-four-experience/sounds/test.mp3") {
      let response: Promise<Response> | undefined
      handlers.fetch({
        request: new Request(`https://host.test${pathname}`, {
          headers: range ? { Range: range } : {},
        }),
        respondWith(value: Promise<Response>) { response = value },
      })
      return response!
    },
  }
}

describe("PWA media range responses", () => {
  it("passes network partial responses through without trying to cache them", async () => {
    const runtime = worker(undefined, new Response("ab", { status: 206 }))
    expect((await runtime.request("bytes=0-1")).status).toBe(206)
    expect(runtime.put).not.toHaveBeenCalled()
  })

  it.each([
    ["bytes=0-1", "ab", "bytes 0-1/6"],
    ["bytes=2-", "cdef", "bytes 2-5/6"],
    ["bytes=-2", "ef", "bytes 4-5/6"],
    ["bytes=3-99", "def", "bytes 3-5/6"],
  ])("serves %s from the complete offline file", async (range, body, contentRange) => {
    const runtime = worker(new Response("abcdef", { headers: { "Content-Type": "audio/mpeg" } }))
    const response = await runtime.request(range)
    expect(response.status).toBe(206)
    expect(response.headers.get("Content-Range")).toBe(contentRange)
    expect(response.headers.get("Content-Length")).toBe(String(body.length))
    expect(response.headers.get("Content-Type")).toBe("audio/mpeg")
    expect(await response.text()).toBe(body)
    expect(runtime.fetch).not.toHaveBeenCalled()
  })

  it.each(["bytes=6-", "bytes=4-2", "bytes=-0"])("rejects unsatisfiable %s", async (range) => {
    const response = await worker(new Response("abcdef")).request(range)
    expect(response.status).toBe(416)
    expect(response.headers.get("Content-Range")).toBe("bytes */6")
  })

  it("ignores unsupported multiple ranges and returns the complete cached file", async () => {
    const response = await worker(new Response("abcdef")).request("bytes=0-1,4-5")
    expect(response.status).toBe(200)
    expect(await response.text()).toBe("abcdef")
  })
})

describe("self-hosted game offline resources", () => {
  it("keeps the requested worker URL with its bootstrap fragment on a cache hit", async () => {
    const path = "/_next/static/chunks/turbopack-worker-xyz.js"
    const cached = new Response("worker", { headers: { "Content-Type": "text/javascript" } })
    Object.defineProperty(cached, "url", { value: "https://host.test" + path })
    const runtime = worker(cached)
    const response = await runtime.request(undefined, path + "#params=bootstrap")
    expect(response.url).toBe("")
    expect(await response.text()).toBe("worker")
    expect(response.headers.get("content-type")).toBe("text/javascript")
    expect(runtime.fetch).not.toHaveBeenCalled()
  })

  it.each(["/billiards-game/worker.js", "/billiards-game/source.tar.gz", "/arcade-games/galaga/game.js", "/arcade-games/deep-field/index.html", "/licenses/oh-hi.txt"])(
    "serves %s from cache even when fetch() has no destination", async (pathname) => {
      const runtime = worker(new Response("offline resource"))
      expect(await (await runtime.request(undefined, pathname)).text()).toBe("offline resource")
      expect(runtime.fetch).not.toHaveBeenCalled()
    },
  )

  it("caches a first successful local game asset for later offline use", async () => {
    const runtime = worker(undefined, new Response("game worker"))
    expect(await (await runtime.request(undefined, "/billiards-game/worker.js")).text()).toBe("game worker")
    expect(runtime.put).toHaveBeenCalledOnce()
  })
})

function offlinePreparation(css: string, cachedStylesheet = false, fontStatus = 200) {
  const origin = "https://host.test"
  const stylesheet = `${origin}/_next/static/chunks/app.css`
  const entries = new Map<string, Response>()
  if (cachedStylesheet) entries.set(stylesheet, new Response(css, { headers: { "Content-Type": "text/css" } }))
  const fetch = vi.fn(async (request: Request) => {
    const url = new URL(request.url)
    if (url.pathname === "/offline-assets.json") return Response.json({ version: 1, assets: [] })
    if (request.url === stylesheet) return new Response(css, { headers: { "Content-Type": "text/css" } })
    if (url.pathname.endsWith(".woff2")) return new Response("font", { status: fontStatus })
    return new Response('<link rel="stylesheet" href="/_next/static/chunks/app.css">', { headers: { "Content-Type": "text/html" } })
  })
  const handlers: Record<string, (event: unknown) => void> = {}
  runInNewContext(readFileSync("public/sw.js", "utf8"), {
    importScripts: vi.fn(),
    Request, Response, Headers, URL, Blob, AbortController, setTimeout, clearTimeout, fetch,
    caches: { open: async () => ({
      match: async (request: Request) => entries.get(request.url)?.clone(),
      put: async (request: Request, response: Response) => { entries.set(request.url, response.clone()) },
      keys: async () => [...entries.keys()].map(url => new Request(url)),
    }) },
    self: { XM_OFFLINE_BUILD: { id: "test", chunks: [] }, location: { origin }, addEventListener: (name: string, handler: (event: unknown) => void) => { handlers[name] = handler } },
  })
  return {
    entries, fetch,
    async prepare() {
      let completion: Promise<unknown> | undefined
      const replies: { type: string; message?: string }[] = []
      handlers.message({
        data: { type: "PREPARE_OFFLINE_PACKAGE", scope: "full" },
        ports: [{ postMessage: (reply: { type: string; message?: string }) => replies.push(reply) }],
        waitUntil(value: Promise<unknown>) { completion = value },
      })
      await completion
      return replies
    },
  }
}

describe("offline Next stylesheet font dependencies", () => {
  const font = "/_next/static/media/797e433ab948586e-s.0r6juujl39pe6.woff2"
  const css = '@font-face{font-family:Geist Mono;src:url(../media/797e433ab948586e-s.0r6juujl39pe6.woff2)format("woff2")}'

  it.each([false, true])("prepares CSS-relative fonts when the stylesheet was cached: %s", async (cached) => {
    const runtime = offlinePreparation(css, cached)
    expect(await runtime.prepare()).toEqual([expect.objectContaining({ type: "OFFLINE_PACKAGE_READY" })])
    expect(runtime.entries.has(`https://host.test${font}`)).toBe(true)
    expect(runtime.fetch.mock.calls.filter(([request]) => new URL(request.url).pathname === font)).toHaveLength(1)
  })

  it("resolves quoted font URLs without fetching external or non-Next dependencies", async () => {
    const runtime = offlinePreparation(`
      @font-face{src:url("../media/first.woff2"),url('../media/second.woff2')}
      @font-face{src:url(https://other.test/_next/static/media/external.woff2)}
      @font-face{src:url(//other.test/_next/static/media/protocol-relative.woff2)}
      @font-face{src:url(/api/private.woff2),url(../../../private.woff2),url(data:font/woff2;base64,AAAA)}
      .icon{background:url(../media/icon.png)}
    `)
    await runtime.prepare()
    expect([...runtime.entries.keys()].filter(url => url.endsWith(".woff2"))).toEqual([
      "https://host.test/_next/static/media/first.woff2",
      "https://host.test/_next/static/media/second.woff2",
    ])
    expect(runtime.fetch.mock.calls.every(([request]) => new URL(request.url).origin === "https://host.test")).toBe(true)
  })

  it("reports incomplete offline preparation if a required font cannot be cached", async () => {
    const runtime = offlinePreparation(css, false, 404)
    expect(await runtime.prepare()).toEqual([expect.objectContaining({ type: "OFFLINE_PACKAGE_ERROR" })])
    expect(runtime.entries.has(`https://host.test${font}`)).toBe(false)
  })
})

function upgradeWorker(previousFull: boolean, failedPath?: string) {
  const origin = "https://host.test"
  const previous = "xm-games-shell-v40"
  const cover = "xm-games-anime-covers-v1"
  const entry = "/theme-four-experience/index.html"
  const chunks = ["/_next/static/chunks/lazy.js", "/_next/static/chunks/turbopack-worker-ai.js"]
  const cachesByName = new Map<string, Map<string, Response>>([
    [previous, new Map(previousFull ? [[entry, new Response("old game")]] : [])],
    ["xm-games-runtime-v40", new Map()],
    [cover, new Map([["/cover", new Response("cover")]])],
  ])
  const key = (request: Request | string) => new URL(typeof request === "string" ? request : request.url, origin).pathname
  const handlers: Record<string, (event: unknown) => void> = {}
  const fetch = vi.fn(async (request: Request) => {
    const path = key(request)
    if (path === failedPath) return new Response("missing", { status: 404 })
    if (path === "/offline-assets.json") return Response.json({ version: 1, assets: [entry] })
    return new Response("new", { headers: { "Content-Type": path.endsWith(".js") ? "text/javascript" : "text/html" } })
  })
  runInNewContext(readFileSync("public/sw.js", "utf8"), {
    importScripts: vi.fn(),
    Request, Response, Headers, URL, Blob, AbortController, setTimeout, clearTimeout, fetch,
    caches: {
      keys: async () => [...cachesByName.keys()],
      delete: async (name: string) => cachesByName.delete(name),
      open: async (name: string) => {
        const files = cachesByName.get(name) ?? new Map<string, Response>()
        cachesByName.set(name, files)
        return {
          match: async (req: Request | string) => files.get(key(req))?.clone(),
          put: async (req: Request, res: Response) => { files.set(key(req), res.clone()) },
          keys: async () => Array.from(files.keys(), path => new Request(origin + path)),
        }
      },
    },
    self: {
      XM_OFFLINE_BUILD: { id: "test", chunks }, location: { origin }, clients: { claim: vi.fn() },
      addEventListener: (name: string, handler: (event: unknown) => void) => { handlers[name] = handler },
    },
  })
  async function dispatch(name: string) {
    let completion: Promise<void> | undefined
    handlers[name]({ waitUntil(value: Promise<void>) { completion = value } })
    await completion
  }
  return { dispatch, cachesByName, previous, cover, entry, chunks,
    newShell: () => [...cachesByName].find(([name]) => name.startsWith("xm-games-shell-") && name !== previous)?.[1] }
}

describe("service worker upgrades", () => {
  it("prepares lazy modules and workers even for a core install without downloading games", async () => {
    const runtime = upgradeWorker(false)
    await runtime.dispatch("install")
    for (const path of runtime.chunks) expect(runtime.newShell()?.has(path)).toBe(true)
    expect(runtime.newShell()?.has(runtime.entry)).toBe(false)
  })

  it("replaces a legacy full package with the new full package, leaving covers untouched", async () => {
    const runtime = upgradeWorker(true)
    await runtime.dispatch("install")
    expect(await runtime.newShell()?.get(runtime.entry)?.text()).toBe("new")
    await runtime.dispatch("activate")
    expect(runtime.cachesByName.has(runtime.previous)).toBe(false)
    expect(runtime.cachesByName.has("xm-games-runtime-v40")).toBe(false)
    expect(runtime.cachesByName.get(runtime.cover)?.has("/cover")).toBe(true)
  })

  it.each(["/theme-four-experience/index.html", "/_next/static/chunks/lazy.js"])(
    "does not finish installation with a missing dependency %s", async path => {
      const runtime = upgradeWorker(true, path)
      await expect(runtime.dispatch("install")).rejects.toThrow()
      expect(runtime.cachesByName.get(runtime.previous)?.has(runtime.entry)).toBe(true)
    },
  )
})

it("b7e7c2a 72d5bd8 returns exactly the requested binary interval or an unsatisfiable range", async () => {
  await fc.assert(fc.asyncProperty(fc.uint8Array({ minLength: 1, maxLength: 256 }),
    fc.nat(255), fc.nat(255), fc.boolean(), async (bytes, start, length, suffix) => {
      const runtime = worker(new Response(Uint8Array.from(bytes)))
      const request = suffix ? "bytes=-" + length : "bytes=" + start + "-" + (start + length)
      const response = await runtime.request(request)
      const expected = suffix ? bytes.slice(Math.max(0, bytes.length - length)) : bytes.slice(start, start + length + 1)
      expect(response.status).toBe(expected.length ? 206 : 416)
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(expected)
      expect(runtime.fetch).not.toHaveBeenCalled()
      expect(runtime.put).not.toHaveBeenCalled()
    }))
})

it("4396d3f c79e797 every missing app route aborts an upgrade without evicting the old package", async () => {
  const script = readFileSync("public/sw.js", "utf8")
  const routes = JSON.parse(script.split("const APP_ROUTES = ")[1].split("]")[0].replace(/,\s*$/, "") + "]") as string[]
  expect(routes.length).toBeGreaterThan(1)
  for (const route of routes) {
    const runtime = upgradeWorker(true, route)
    await expect(runtime.dispatch("install"), route).rejects.toThrow()
    expect(runtime.cachesByName.get(runtime.previous)?.has(runtime.entry)).toBe(true)
    expect(runtime.cachesByName.get(runtime.cover)?.has("/cover")).toBe(true)
  }
})

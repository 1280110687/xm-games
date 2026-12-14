/* global importScripts */
importScripts("/offline-build.js")
const CACHE_VERSION = `v41-${self.XM_OFFLINE_BUILD.id}`
const SHELL_CACHE = `xm-games-shell-${CACHE_VERSION}`
const RUNTIME_CACHE = `xm-games-runtime-${CACHE_VERSION}`
const OWNED_CACHE = /^xm-games-(?:shell|runtime)-v[0-9]+(?:-|$)/
const OFFLINE_ASSET_MANIFEST = "/offline-assets.json"

// Keep this list aligned with every non-API app/**/page.tsx route. The test in
// app/manifest.test.ts protects future pages from being omitted accidentally.
const APP_ROUTES = [
  "/",
  "/2048",
  "/alternating-trail",
  "/anime-tracker",
  "/base64-tool",
  "/bingo",
  "/bingo-cards",
  "/billiards",
  "/galaga",
  "/bubbo-bubbo",
  "/puzzling-potions",
  "/deep-field",
  "/pinball-schminball",
  "/radius-raid",
  "/chess",
  "/chinese-chess",
  "/go",
  "/gomoku",
  "/json-tool",
  "/memory-match",
  "/minesweeper",
  "/neon-breaker",
  "/oh-hi",
  "/qr-code",
  "/reversi",
  "/schulte-grid",
  "/settings",
  "/snake",
  "/sudoku",
  "/tetris",
  "/text-crypto",
  "/text-tool",
]

const STATIC_SHELL = [
  "/manifest.webmanifest",
  OFFLINE_ASSET_MANIFEST,
  "/favicon.ico",
  "/icons/xm-controller.ico",
  "/icons/xm-controller-32.png",
  "/icons/xm-controller-apple-180.png",
  "/icons/xm-controller-192.png",
  "/icons/xm-controller-512.png",
  "/icons/xm-controller-maskable-512.png",
  "/images/brand/xm-controller-mark.png",
]

const SENSITIVE_SEARCH_PATTERN =
  /(?:sdp|ice|candidate|token|credential|offer|answer)/i
const NEXT_STATIC_PATTERN = /\/_next\/static\/[^"'\\\s<>()]+/g
const NAVIGATION_TIMEOUT_MS = 4_000
const OFFLINE_WARM_CONCURRENCY = 2

function isSensitiveRequest(request, url) {
  if (url.pathname.startsWith("/api/")) return true
  if (url.search && SENSITIVE_SEARCH_PATTERN.test(url.search)) return true
  if (request.headers.has("authorization")) return true
  if (request.headers.has("rsc")) return true
  if (request.headers.has("next-router-prefetch")) return true
  return false
}

function canCacheResponse(response) {
  const cacheControl = response.headers.get("cache-control") ?? ""
  return (
    response.ok &&
    response.status !== 206 &&
    (response.type === "basic" || response.type === "default") &&
    !/(?:^|,)\s*(?:private|no-store)\b/i.test(cacheControl)
  )
}

function createSameOriginRequest(resource) {
  const url = new URL(resource, self.location.origin)
  return new Request(url.href, { credentials: "same-origin" })
}

function extractNextStaticResources(html) {
  const resources = new Set()

  for (const match of html.matchAll(NEXT_STATIC_PATTERN)) {
    const rawPath = match[0].replaceAll("&amp;", "&")
    const url = new URL(rawPath, self.location.origin)

    if (
      url.origin === self.location.origin &&
      url.pathname.startsWith("/_next/static/")
    ) {
      resources.add(`${url.pathname}${url.search}`)
    }
  }

  return resources
}

function extractNextStaticFonts(css, stylesheetUrl) {
  const resources = new Set()
  const urls = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]+))\s*\)/gi

  for (const match of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(urls)) {
    try {
      const url = new URL(match[1] ?? match[2] ?? match[3], stylesheetUrl)
      if (
        url.origin === self.location.origin &&
        url.pathname.startsWith("/_next/static/") &&
        /\.(?:woff2?|ttf|otf)$/i.test(url.pathname)
      ) {
        resources.add(`${url.pathname}${url.search}`)
      }
    } catch { /* Invalid CSS URLs are not offline dependencies. */ }
  }

  return resources
}

async function fetchAndCache(cache, resource) {
  const request =
    resource instanceof Request
      ? resource
      : createSameOriginRequest(resource)
  const response = await fetch(request)

  const pathname = new URL(request.url).pathname
  const invalidScript = pathname.startsWith("/_next/static/") && pathname.endsWith(".js") &&
    !/(java|ecma)script/i.test(response.headers.get("content-type") ?? "")
  if (!canCacheResponse(response) || invalidScript) {
    throw new Error(`Unable to precache ${request.url}: ${response.status}`)
  }

  await cache.put(request, response.clone())
  return response
}

async function fetchAndCacheIfMissing(cache, resource) {
  const request =
    resource instanceof Request
      ? resource
      : createSameOriginRequest(resource)
  const cached = await cache.match(request)
  const response = cached ?? await fetchAndCache(cache, request)
  const url = new URL(request.url)
  if (
    url.origin === self.location.origin &&
    url.pathname.startsWith("/_next/static/") &&
    url.pathname.endsWith(".css") &&
    (response.headers.get("content-type") ?? "").includes("text/css")
  ) {
    const fonts = extractNextStaticFonts(await response.clone().text(), request.url)
    await mapWithConcurrency(
      [...fonts],
      OFFLINE_WARM_CONCURRENCY,
      (font) => fetchAndCacheIfMissing(cache, font),
    )
  }
  return response
}

async function mapWithConcurrency(items, concurrency, task) {
  let nextIndex = 0
  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (nextIndex < items.length) {
        const item = items[nextIndex]
        nextIndex += 1
        await task(item)
      }
    },
  )

  await Promise.all(workers)
}

async function precacheCoreShell() {
  const cache = await caches.open(SHELL_CACHE)
  const homeResponse = await fetchAndCacheIfMissing(cache, "/")
  const contentType = homeResponse.headers.get("content-type") ?? ""
  const homeHtml = contentType.includes("text/html")
    ? await homeResponse.text()
    : ""

  await mapWithConcurrency(
    STATIC_SHELL,
    OFFLINE_WARM_CONCURRENCY,
    (resource) => fetchAndCacheIfMissing(cache, resource),
  )
  const themeStyles = (await readOfflineAssetManifest(cache))
    .filter(asset => asset.startsWith("/theme-styles/"))
  await mapWithConcurrency(
    [...extractNextStaticResources(homeHtml), ...themeStyles],
    OFFLINE_WARM_CONCURRENCY,
    (resource) => fetchAndCacheIfMissing(cache, resource),
  )
}

async function warmApplicationShell() {
  await precacheCoreShell()
  const cache = await caches.open(SHELL_CACHE)
  const nextStaticResources = new Set(self.XM_OFFLINE_BUILD.chunks)
  const failures = []

  // Registration is deferred by the host. Install must finish all routes
  // and their executable dependencies before the incumbent can be replaced.
  await mapWithConcurrency(
    APP_ROUTES.filter((route) => route !== "/"),
    OFFLINE_WARM_CONCURRENCY,
    async (route) => {
      try {
        const response = await fetchAndCacheIfMissing(cache, route)
        const contentType = response.headers.get("content-type") ?? ""
        if (!contentType.includes("text/html")) return

        const html = await response.text()
        for (const resource of extractNextStaticResources(html)) {
          nextStaticResources.add(resource)
        }
      } catch (error) {
        failures.push({ resource: route, error })
      }
    },
  )

  await mapWithConcurrency(
    [...nextStaticResources],
    OFFLINE_WARM_CONCURRENCY,
    async (resource) => {
      try {
        await fetchAndCacheIfMissing(cache, resource)
      } catch (error) {
        failures.push({ resource, error })
      }
    },
  )

  if (failures.length > 0) {
    throw new Error(
      `Unable to prepare ${failures.length} core offline resources: ${failures
        .slice(0, 3)
        .map(({ resource }) => resource)
        .join(", ")}`,
    )
  }

  return {
    scope: "core",
    routeCount: APP_ROUTES.length,
    resourceCount: (await cache.keys()).length,
  }
}

async function readOfflineAssetManifest(cache) {
  const response = await fetchAndCacheIfMissing(cache, OFFLINE_ASSET_MANIFEST)
  const manifest = await response.clone().json()

  if (
    manifest?.version !== 1 ||
    !Array.isArray(manifest.assets) ||
    manifest.assets.some(
      (asset) => typeof asset !== "string" || !asset.startsWith("/"),
    )
  ) {
    throw new Error("Offline asset manifest is invalid.")
  }

  return manifest.assets
}

async function warmFullOfflinePackage() {
  await warmApplicationShell()
  const cache = await caches.open(SHELL_CACHE)
  const offlineAssets = await readOfflineAssetManifest(cache)
  const failures = []

  await mapWithConcurrency(
    offlineAssets,
    OFFLINE_WARM_CONCURRENCY,
    async (resource) => {
      try {
        await fetchAndCacheIfMissing(cache, resource)
      } catch (error) {
        failures.push({ resource, error })
      }
    },
  )

  if (failures.length > 0) {
    throw new Error(
      `Unable to prepare ${failures.length} full offline resources: ${failures
        .slice(0, 3)
        .map(({ resource }) => resource)
        .join(", ")}`,
    )
  }

  return {
    scope: "full",
    routeCount: APP_ROUTES.length,
    resourceCount: (await cache.keys()).length,
  }
}

let corePreparation
let fullPreparation

function prepareOfflinePackage(scope) {
  if (scope === "full") {
    if (!fullPreparation) {
      fullPreparation = Promise.resolve(corePreparation)
        .catch(() => undefined)
        .then(() => warmFullOfflinePackage())
        .catch((error) => {
          fullPreparation = undefined
          throw error
        })
    }
    return fullPreparation
  }

  if (fullPreparation) return fullPreparation
  if (!corePreparation) {
    corePreparation = warmApplicationShell().catch((error) => {
      corePreparation = undefined
      throw error
    })
  }
  return corePreparation
}

async function updateCache(cacheName, request, response) {
  if (!canCacheResponse(response)) return
  const cache = await caches.open(cacheName)
  await cache.put(request, response.clone())
}

async function matchCurrentCaches(request, runtimeFirst = false) {
  const [shellCache, runtimeCache] = await Promise.all([
    caches.open(SHELL_CACHE),
    caches.open(RUNTIME_CACHE),
  ])
  const cachesInOrder = runtimeFirst
    ? [runtimeCache, shellCache]
    : [shellCache, runtimeCache]

  for (const cache of cachesInOrder) {
    const response = await cache.match(request)
    if (response) return response
  }

  return undefined
}

async function offlineNavigationFallback(request) {
  const exactMatch = await matchCachedNavigation(request)
  if (exactMatch) return exactMatch

  return (
    (await matchCurrentCaches(createSameOriginRequest("/"), true)) ??
    Response.error()
  )
}

async function matchCachedNavigation(request) {
  const exactMatch = await matchCurrentCaches(request, true)
  if (exactMatch) return exactMatch

  const url = new URL(request.url)
  if (!url.search) return undefined

  return matchCurrentCaches(createSameOriginRequest(url.pathname), true)
}

async function fetchNavigation(request) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), NAVIGATION_TIMEOUT_MS)

  try {
    return await fetch(request, { signal: controller.signal })
  } finally {
    clearTimeout(timeout)
  }
}

async function networkFirstNavigation(request) {
  try {
    const response = await fetchNavigation(request)
    await updateCache(RUNTIME_CACHE, request, response)
    return response
  } catch {
    return offlineNavigationFallback(request)
  }
}

async function cachedFirstNavigation(request, event) {
  const cached = await matchCachedNavigation(request)
  if (!cached) return networkFirstNavigation(request)

  event.waitUntil(
    fetchNavigation(request)
      .then((response) => updateCache(RUNTIME_CACHE, request, response))
      .catch(() => undefined),
  )
  return cached
}

async function cacheFirst(request) {
  const url = new URL(request.url)
  const bootstrap = url.pathname.startsWith("/_next/static/chunks/turbopack-worker-")
  let response = await matchCurrentCaches(request)
  if (!response && bootstrap && url.search) {
    response = await matchCurrentCaches(createSameOriginRequest(url.pathname))
  }
  if (!response) {
    response = await fetch(request)
    await updateCache(RUNTIME_CACHE, request, response)
  }
  // A cached Response.url lacks #params. Returning a fresh response makes
  // the browser use the original worker URL, including the bootstrap graph.
  if (bootstrap && response.ok) {
    return new Response(response.body, { headers: response.headers, status: response.status })
  }
  return response
}

// Safari probes media with Range requests. Cache Storage only accepts whole
// responses; when offline, slice that whole file into the requested byte range.
async function cachedRangeResponse(request) {
  const cached = await matchCurrentCaches(createSameOriginRequest(request.url))
  if (!cached || cached.status !== 200) return fetch(request)

  const range = /^bytes=(\d*)-(\d*)$/i.exec(request.headers.get("range")?.trim() ?? "")
  // HTTP permits ignoring unsupported/malformed ranges and serving the whole file.
  if (!range || (!range[1] && !range[2]) || request.headers.has("if-range")) return cached

  const blob = await cached.blob()
  const size = blob.size
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
  const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || start > end) {
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } })
  }

  const headers = new Headers(cached.headers)
  headers.delete("Content-Encoding")
  headers.set("Accept-Ranges", "bytes")
  headers.set("Content-Range", `bytes ${start}-${end}/${size}`)
  headers.set("Content-Length", String(end - start + 1))
  return new Response(blob.slice(start, end + 1), { status: 206, statusText: "Partial Content", headers })
}

async function hasPreviousFullPackage() {
  // v40 and older did not write a completion marker. The 3D entry only
  // exists in the shell cache after a full download, never during core warmup.
  for (const name of await caches.keys()) {
    if (name === SHELL_CACHE || !name.startsWith("xm-games-shell-v")) continue
    const previous = await caches.open(name)
    if (await previous.match(createSameOriginRequest("/theme-four-experience/index.html"))) return true
  }
  return false
}

self.addEventListener("install", (event) => {
  // Do not call skipWaiting here. An update must stay waiting until existing
  // tabs using the previous Next.js chunks have closed or accepted an update.
  // Registration is deferred by the host until idle or explicit install intent.
  // Keep route completeness here so activating an update cannot discard the
  // previous offline package before its replacement is ready.
  event.waitUntil(hasPreviousFullPackage().then((full) =>
    full ? prepareOfflinePackage("full") : warmApplicationShell(),
  ))
})

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") {
    event.waitUntil(self.skipWaiting())
    return
  }

  if (event.data?.type === "WARM_OFFLINE_CACHE") {
    event.waitUntil(
      prepareOfflinePackage("core").catch((error) => {
        console.warn("[pwa] Core offline cache preparation failed:", error)
      }),
    )
    return
  }

  if (event.data?.type === "PREPARE_OFFLINE_PACKAGE") {
    const scope = event.data.scope === "full" ? "full" : "core"
    const replyPort = event.ports[0]

    event.waitUntil(
      prepareOfflinePackage(scope)
        .then((result) => {
          replyPort?.postMessage({ type: "OFFLINE_PACKAGE_READY", ...result })
        })
        .catch((error) => {
          replyPort?.postMessage({
            type: "OFFLINE_PACKAGE_ERROR",
            message: error instanceof Error ? error.message : String(error),
          })
        }),
    )
  }
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) =>
        Promise.all(
          cacheNames
            .filter(
              (cacheName) =>
                OWNED_CACHE.test(cacheName) &&
                cacheName !== SHELL_CACHE &&
                cacheName !== RUNTIME_CACHE,
            )
            .map((cacheName) => caches.delete(cacheName)),
        ),
      )
      .then(() => self.clients.claim()),
  )
})

self.addEventListener("fetch", (event) => {
  const { request } = event
  if (request.method !== "GET") return

  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (isSensitiveRequest(request, url)) return

  if (request.mode === "navigate") {
    event.respondWith(cachedFirstNavigation(request, event))
    return
  }

  const isStaticAsset =
    STATIC_SHELL.includes(url.pathname) ||
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/theme-four-experience/") ||
    url.pathname.startsWith("/billiards-game/") ||
    url.pathname.startsWith("/arcade-games/") ||
    url.pathname.startsWith("/licenses/") ||
    url.pathname.startsWith("/theme-four/") ||
    ["audio", "font", "image", "script", "style", "video", "worker"].includes(
      request.destination,
    )

  if (isStaticAsset) {
    event.respondWith(request.headers.has("range") ? cachedRangeResponse(request) : cacheFirst(request))
  }
})

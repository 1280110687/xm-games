// Run against a local production build. No outside services or personal browser profile.
import assert from "node:assert/strict"
import fc from "fast-check"
import { chromium } from "playwright-core"

const origin = "http://127.0.0.1:" + Number(process.env.PORT || 3000)
const themes = ["theme-pocket", "theme-three", "theme-retro", "theme-four"]
const languages = { en: "en", zh: "zh-CN", th: "th" }
const add = { en: "Add Anime", zh: "添加番剧", th: "เพิ่มอนิเมะ" }
const routes = ["/bingo", "/gomoku", "/anime-tracker"]
const browser = await chromium.launch({ channel: "chrome" })
const seed = Number(process.env.FC_SEED ?? 34786)
let checked = 0

async function check({ theme, locale, route, width, height }) {
  const context = await browser.newContext({
    viewport: { width, height }, locale: languages[locale],
    serviceWorkers: "block", reducedMotion: "reduce",
  })
  try {
    const page = await context.newPage()
    const active = theme === "theme-arcade" ? "theme-pocket" : theme
    page.setDefaultTimeout(5000)
    const top = width < 768 ? 44 : 0
    const session = await context.newCDPSession(page)
    await session.send("Emulation.setSafeAreaInsetsOverride", { insets: { top, bottom: top ? 20 : 0 } })
    const errors = []
    page.on("pageerror", error => errors.push(error.name))
    const title = "Series " + width + " " + height
    await page.route("**/*", request => {
      const url = new URL(request.request().url())
      if (url.origin === origin) return request.continue()
      if (url.hostname === "api.bgm.tv" || url.hostname === "api.jikan.moe")
        return request.fulfill({ json: { data: url.hostname === "api.bgm.tv" ? [{ id: 1, name: title, eps: 12 }] : [] } })
      return request.abort()
    })
    await page.addInitScript(({ theme }) => {
      localStorage.setItem("xm-games-theme:v1", theme)
    }, { theme })
    const response = await page.goto(origin + route)
    assert.equal(response.status(), 200)
    // 1f2e17a, 23eaf15, 0a6431c, 4b1c191, 31afa87
    const html = await response.text()
    assert.match(html, /data-locale-pending="true"/)
    await page.waitForFunction(lang => !document.querySelector("[data-locale-pending]") &&
      document.documentElement.lang === lang && document.title.includes("XM-Games"), languages[locale])
    await page.evaluate(() => document.fonts.ready.then(() => null))
    const header = page.locator("header").first()
    await header.waitFor()
    const control = header.locator("a, button").first()
    assert.ok((await control.boundingBox()).y >= top, "header control intersects simulated cutout")
    const state = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      translate: document.documentElement.translate,
      cover: document.querySelector('meta[name="viewport"]').content.includes("viewport-fit=cover"),
      overflow: document.documentElement.scrollWidth - innerWidth,
    }))
    assert.deepEqual(state, { theme: active, translate: false, cover: true, overflow: 0 })

    // 0ec4c2f, 7a01944, 14c1646 (retired theme migrates to pocket).
    if (active === "theme-pocket") {
      const button = page.locator(".pocket-header-controls .language-switcher-trigger")
      await button.waitFor()
      const bounds = await button.boundingBox()
      const icon = await button.locator("svg").first().boundingBox()
      for (const [pos, length] of [["x", "width"], ["y", "height"]])
        assert.ok(Math.abs(bounds[pos] + bounds[length] / 2 - icon[pos] - icon[length] / 2) <= 1, "off-center language icon")
      await button.click()
      await page.getByRole("listbox").waitFor()
      await page.keyboard.press("Escape")
    }

    // 329707d, 38cc635, 7a67cc6, 5a4c031, 196de65
    if (route !== "/anime-tracker") {
      const bingo = route === "/bingo"
      const cells = page.locator(bingo ? ".bingo-board-number" : ".board-intersection")
      await cells.first().waitFor()
      assert.equal(await cells.count(), bingo ? 75 : 225)
      const inside = await cells.evaluateAll(nodes => nodes.every(node => {
        const r = node.getBoundingClientRect()
        return r.left >= -1 && r.right <= innerWidth + 1 && r.width > 0 && r.height > 0
      }))
      assert.ok(inside, "board clipped")
    } else {
      // e920fa2, 31a3565. Exercise the current list interaction with synthetic results.
      await page.getByRole("button", { name: add[locale], exact: true }).first().click()
      const dialog = page.getByRole("dialog")
      await dialog.waitFor()
      assert.ok(await dialog.evaluate(node =>
        ["aria-labelledby", "aria-describedby"].every(attr =>
          document.getElementById(node.getAttribute(attr))?.textContent.trim())))
      await dialog.getByRole("searchbox").fill(title)
      await dialog.locator("#anime-search-results button").first().click()
      assert.equal(await dialog.locator("#anime-title").inputValue(), title)
      await page.keyboard.press("Escape")
      await dialog.waitFor({ state: "hidden" })
    }
    // 23eaf15 uses the same controller mark on three home screens and in the clubhouse menu.
    if (route === "/bingo") {
      if (active === "theme-four") await page.locator(".theme-four-menu-trigger").click()
      else await page.goto(origin)
      const mark = page.locator(".xm-brand-mark img").first()
      await mark.waitFor()
      assert.equal(await mark.getAttribute("src"), "/images/brand/xm-controller-mark.png")
      await mark.evaluate(image => image.decode())
      if (active === "theme-pocket") {
        const nav = page.locator(".pocket-navigation")
        const before = await nav.boundingBox()
        await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight))
        const after = await nav.boundingBox()
        assert.ok(Math.abs(after.y - before.y) <= 1 && after.y + after.height <= height + 1)
      }
    }
    assert.deepEqual(errors, [])
    checked++
  } finally {
    await context.close()
  }
}

const size = fc.record({
  theme: fc.constantFrom(...themes), locale: fc.constantFrom(...Object.keys(languages)),
  route: fc.constantFrom(...routes), width: fc.integer({ min: 320, max: 1440 }),
  height: fc.integer({ min: 568, max: 1080 }),
})
const examples = themes.flatMap(theme => Object.keys(languages).flatMap((locale, index) =>
  routes.map((route, offset) => {
    const [width, height] = [[320, 568], [390, 844], [1366, 768]][(index + offset) % 3]
    return [{ theme, locale, route, width, height }]
  })))
examples.push([{ theme: "theme-arcade", locale: "zh", route: "/bingo", width: 375, height: 667 }])
try {
  await fc.assert(fc.asyncProperty(size, check), { seed, examples, numRuns: examples.length + 12 })
  console.log("Validated", checked, "browser cases, seed", seed)
} finally {
  await browser.close()
}

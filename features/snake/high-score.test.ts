import { afterEach, describe, expect, it, vi } from "vitest"
import { readSnakeHighScore, saveSnakeHighScore } from "./high-score"

afterEach(() => vi.unstubAllGlobals())

describe("optional snake high score storage", () => {
  it("continues locally when accessing the storage object itself throws", () => {
    vi.stubGlobal("window", { get localStorage() { throw new Error("denied") } })
    expect(readSnakeHighScore()).toBe(0)
    expect(saveSnakeHighScore(5)).toBe(false)
  })
  it("handles quota failures without losing a previously readable high score", () => {
    vi.stubGlobal("window", { localStorage: { getItem: () => "22", setItem() { throw new Error("full") } } })
    expect(readSnakeHighScore()).toBe(22)
    expect(saveSnakeHighScore(23)).toBe(false)
  })
  it("keeps the original storage key and score format", () => {
    const setItem = vi.fn()
    vi.stubGlobal("window", { localStorage: { getItem: () => "-8", setItem } })
    expect(readSnakeHighScore()).toBe(0)
    expect(saveSnakeHighScore(18)).toBe(true)
    expect(setItem).toHaveBeenCalledWith("snakeHighScore", "18")
  })
})

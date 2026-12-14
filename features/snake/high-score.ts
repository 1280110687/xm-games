const KEY = "snakeHighScore"

export function readSnakeHighScore(): number {
  try {
    const score = Number.parseInt(window.localStorage.getItem(KEY) ?? "0", 10)
    return Number.isFinite(score) ? Math.max(0, score) : 0
  } catch {
    return 0
  }
}

export function saveSnakeHighScore(score: number): boolean {
  try {
    window.localStorage.setItem(KEY, String(score))
    return true
  } catch {
    return false
  }
}

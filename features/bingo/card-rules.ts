import type { BingoCardGrid } from "./cards"

export type { BingoCardGrid } from "./cards"

// Row-major offsets. Build the 14 winning masks once, outside the draw loop.
const axis = [0, 1, 2, 3, 4]
const wins = [
  ...axis.map(row => axis.map(column => row * 5 + column)),
  ...axis.map(column => axis.map(row => row * 5 + column)),
  [0, 6, 12, 18, 24],
  [4, 8, 12, 16, 20],
  [0, 4, 20, 24],
  [6, 8, 16, 18],
].map(cells => cells.reduce((mask, cell) => mask | (1 << cell), 0))

export function checkBingo(
  card: BingoCardGrid,
  markedNumbers: ReadonlySet<number>,
): boolean {
  let marked = 0
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 5; col++) {
      const value = card[row][col]
      if (value === null || markedNumbers.has(value)) marked |= 1 << (5 * row + col)
    }
  }
  for (const mask of wins) {
    if ((marked & mask) === mask) return true
  }
  return false
}

export function removeMarkedNumber(
  markedNumbers: Set<number>,
  number: number,
): Set<number> {
  if (!markedNumbers.has(number)) return markedNumbers

  const nextMarkedNumbers = new Set(markedNumbers)
  nextMarkedNumbers.delete(number)
  return nextMarkedNumbers
}

export function getMarkedNumbersNewestFirst(
  markedNumbers: ReadonlySet<number>,
): number[] {
  return Array.from(markedNumbers).reverse()
}

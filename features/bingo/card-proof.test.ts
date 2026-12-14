import { it } from "vitest"
import { checkBingo } from "./card-rules"

// Independent specification in five 5-bit rows, from left to right.
// Bit 2 is the free center of row c. Every valid card is a relabeling
// of the 24 non-free positions because the implementation only tests membership.
function specification(bits: number) {
  const a = bits & 31
  const b = (bits >> 5) & 31
  const c = (bits >> 10) & 31
  const d = (bits >> 15) & 31
  const e = bits >> 20
  return a === 31 || b === 31 || c === 31 || d === 31 || e === 31 ||
    (a & b & c & d & e) !== 0 ||
    (a & e & 17) === 17 || (b & d & 10) === 10 ||
    Boolean((a & 1) && (b & 2) && (d & 8) && (e & 16)) ||
    Boolean((a & 16) && (b & 8) && (d & 2) && (e & 1))
}

it("matches the winning rules on all 2^24 free-center card states", () => {
  const card = Array.from({ length: 5 }, (_, row) =>
    Array.from({ length: 5 }, (_, col) => row === 2 && col === 2 ? null : 15 * col + row + 1))
  const positions = new Int32Array(76)
  card.flat().forEach((value, i) => { if (value !== null) positions[value] = 1 << i })
  class Marked extends Set<number> {
    bits = 0
    has(value: number) { return Boolean(this.bits & positions[value]) }
  }
  const marked = new Marked()
  for (let state = 0; state < 2 ** 24; state++) {
    marked.bits = (state & 4095) | 4096 | ((state >> 12) << 13)
    if (checkBingo(card, marked) !== specification(marked.bits))
      throw new Error("Counterexample " + marked.bits.toString(2).padStart(25, "0"))
  }
}, 30_000)

import fc from "fast-check"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createBingoCard } from "./cards"
import { BINGO_LAN_GUEST_STORAGE_KEY, BingoLanGuestController } from "./lan-controller"
import { LanSignalingClient } from "../multiplayer/signaling-client"

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function guest(roomId = "123456") {
  const profile = {
    roomId, playerId: "player-manual", nickname: "Guest",
    cards: [createBingoCard("card-one")], ready: true,
  }
  const stored = new Map([[BINGO_LAN_GUEST_STORAGE_KEY, JSON.stringify(profile)]])
  vi.stubGlobal("window", {})
  vi.stubGlobal("RTCPeerConnection", class {})
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    removeItem: (key: string) => stored.delete(key),
  })
  const join = vi.spyOn(LanSignalingClient.prototype, "joinRoom").mockImplementation(() => new Promise(() => {}))
  const controller = new BingoLanGuestController({
    onProfile: vi.fn(), onRoom: vi.fn(), onStatus: vi.fn(), onError: vi.fn(),
  })
  return { controller, join, profile }
}

describe("Bingo guest reload", () => {
  it("restores manual entry including the original cards and identity, but never after leaving", () => {
    const { controller, profile, join } = guest()
    expect(controller.restore("")).toBe(true)
    expect(controller.currentProfile).toEqual(profile)
    expect(join).toHaveBeenCalledWith(profile.roomId, expect.any(String))
    controller.leave()
    expect(controller.restore("")).toBe(false)
    expect(join).toHaveBeenCalledTimes(1)
  })
  it("does not resume the old room through an invitation for another room", () => {
    const { controller, join } = guest()
    expect(controller.restore("654321")).toBe(false)
    expect(join).not.toHaveBeenCalled()
    expect(controller.restore("123456")).toBe(true)
    controller.dispose()
  })
})

it("86f747a restores manual entries and matching invitations, never a different room", () => {
  const code = fc.integer({ min: 0, max: 999999 }).map(n => String(n).padStart(6, "0"))
  fc.assert(fc.property(code, code, fc.constantFrom("manual", "same", "invite"), (id, other, entry) => {
    const { controller, join, profile } = guest(id)
    try {
      const invite = entry === "manual" ? "" : entry === "same" ? id : other
      const allowed = !invite || invite === id
      expect(controller.restore(invite)).toBe(allowed)
      expect(join).toHaveBeenCalledTimes(Number(allowed))
      if (allowed) {
        expect(controller.currentProfile).toEqual(profile)
        controller.leave()
        expect(controller.restore("")).toBe(false)
      }
    } finally {
      controller.dispose()
      join.mockRestore()
      vi.unstubAllGlobals()
    }
  }))
})

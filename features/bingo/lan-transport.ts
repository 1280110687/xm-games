import {
  LanSignalingClient,
  LanSignalingError,
  type LanIceCandidatePayload,
  type LanRoomSession,
  type LanSignalMessage,
} from "../multiplayer/signaling-client"
import { isBingoCard, type BingoCard } from "./cards"
import { toBingoLanPublicState, type BingoLanHostState } from "./lan-game"
import {
  serializeBingoLanMessage,
  type BingoLanMessage,
  type BingoLanMessageType,
} from "./lan-protocol"

export const BINGO_LAN_GAME_ID = "bingo"
export const BINGO_LAN_ENGINE_VERSION = "bingo-caller-v1"
export const BINGO_LAN_DATA_CHANNEL_LABEL = "xm-games-bingo-v1"
export const BINGO_LAN_HOST_STORAGE_KEY = "xm-games:bingo:lan-host:v1"
export const BINGO_LAN_GUEST_STORAGE_KEY = "xm-games:bingo:lan-guest:v1"

const SIGNAL_POLL_DELAY_MS = 750
const SIGNAL_POLL_HIDDEN_DELAY_MS = 2_500
export const SIGNAL_RELEASE_DELAY_MS = 2_000
export const DATA_HEARTBEAT_MS = 10_000
export const DATA_TIMEOUT_MS = 35_000

export interface BingoLanGuestProfile {
  roundId?: string
  roomId: string
  playerId: string
  nickname: string
  cards: BingoCard[]
  ready: boolean
}

export interface StoredHostSession {
  version: 1
  session: LanRoomSession
  state: BingoLanHostState
}

export function signalingClient(): LanSignalingClient {
  return new LanSignalingClient({
    gameIdentity: {
      gameId: BINGO_LAN_GAME_ID,
      engineVersion: BINGO_LAN_ENGINE_VERSION,
    },
  })
}

export function createId(): string {
  if (!globalThis.crypto?.randomUUID) throw new Error("crypto.randomUUID is unavailable")
  return globalThis.crypto.randomUUID()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isHostSession(value: unknown): value is LanRoomSession {
  if (!isRecord(value)) return false
  return (
    value.gameId === BINGO_LAN_GAME_ID
    && value.engineVersion === BINGO_LAN_ENGINE_VERSION
    && typeof value.roomId === "string"
    && typeof value.peerId === "string"
    && value.role === "host"
    && typeof value.token === "string"
    && Number.isSafeInteger(value.cursor)
    && typeof value.expiresAt === "string"
  )
}

function isHostState(value: unknown): value is BingoLanHostState {
  if (!isRecord(value) || !Array.isArray(value.players)) return false
  try {
    const publicState = toBingoLanPublicState(value as unknown as BingoLanHostState)
    if (publicState.roomId !== value.roomId) return false
    return value.players.every((player) => (
      isRecord(player)
      && Array.isArray(player.cards)
      && player.cards.length <= 4
      && player.cards.every(isBingoCard)
    ))
  } catch {
    return false
  }
}

function isGuestProfile(value: unknown): value is BingoLanGuestProfile {
  if (!isRecord(value) || !Array.isArray(value.cards)) return false
  return (
    /^\d{6}$/u.test(String(value.roomId))
    && typeof value.playerId === "string"
    && value.playerId.length >= 8
    && typeof value.nickname === "string"
    && value.nickname.trim().length >= 1
    && Array.from(value.nickname.trim()).length <= 16
    && value.cards.length <= 4
    && value.cards.every(isBingoCard)
    && typeof value.ready === "boolean"
  )
}

export function readHostStorage(): StoredHostSession | null {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(BINGO_LAN_HOST_STORAGE_KEY) ?? "null")
    if (
      !isRecord(parsed)
      || parsed.version !== 1
      || !isHostSession(parsed.session)
      || !isHostState(parsed.state)
      || parsed.session.roomId !== parsed.state.roomId
    ) return null
    return parsed as unknown as StoredHostSession
  } catch {
    return null
  }
}

export function readGuestStorage(): BingoLanGuestProfile | null {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(BINGO_LAN_GUEST_STORAGE_KEY) ?? "null")
    return isGuestProfile(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function getIceServers(): RTCIceServer[] {
  const raw = process.env.NEXT_PUBLIC_LAN_ICE_SERVERS?.trim()
  if (!raw) return []
  const urls = raw.split(",").map((url) => url.trim()).filter(Boolean)
  return urls.length > 0 ? [{ urls }] : []
}

export function waitFor(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener("abort", () => {
      clearTimeout(timer)
      resolve()
    }, { once: true })
  })
}

export function signalPollDelay(): number {
  return typeof document !== "undefined" && document.hidden
    ? SIGNAL_POLL_HIDDEN_DELAY_MS
    : SIGNAL_POLL_DELAY_MS
}

export function signalDescription(message: LanSignalMessage): RTCSessionDescriptionInit | null {
  if ((message.type !== "offer" && message.type !== "answer") || !isRecord(message.payload)) {
    return null
  }
  if (typeof message.payload.sdp !== "string") return null
  return { type: message.type, sdp: message.payload.sdp }
}

export function signalCandidate(message: LanSignalMessage): RTCIceCandidateInit | null {
  if (message.type !== "ice" || !isRecord(message.payload)) return null
  const payload = message.payload
  if (
    typeof payload.candidate !== "string"
    || (payload.sdpMid !== null && typeof payload.sdpMid !== "string")
    || (payload.sdpMLineIndex !== null && !Number.isSafeInteger(payload.sdpMLineIndex))
  ) return null
  return {
    candidate: payload.candidate,
    sdpMid: payload.sdpMid as string | null,
    sdpMLineIndex: payload.sdpMLineIndex as number | null,
    ...(payload.usernameFragment === undefined
      ? {}
      : { usernameFragment: payload.usernameFragment as string | null }),
  }
}

export function icePayload(candidate: RTCIceCandidate): LanIceCandidatePayload {
  const json = candidate.toJSON()
  return {
    candidate: candidate.candidate,
    sdpMid: json.sdpMid ?? null,
    sdpMLineIndex: json.sdpMLineIndex ?? null,
    ...(json.usernameFragment === undefined
      ? {}
      : { usernameFragment: json.usernameFragment }),
  }
}

export function sendChannelMessage<Type extends BingoLanMessageType>(
  channel: RTCDataChannel,
  message: BingoLanMessage<Type>,
): boolean {
  if (channel.readyState !== "open") return false
  try {
    channel.send(serializeBingoLanMessage(message))
    return true
  } catch {
    return false
  }
}

export function terminalSignalError(error: unknown): boolean {
  return error instanceof LanSignalingError && (
    error.status === 401
    || error.status === 404
    || error.status === 410
    || error.code === "ROOM_NOT_FOUND"
    || error.code === "GAME_MISMATCH"
    || error.code === "ENGINE_MISMATCH"
  )
}

export function guestFacingSignalingError(error: unknown): string {
  if (error instanceof LanSignalingError && (
    error.code === "ROOM_NOT_FOUND"
    || error.code === "ROOM_EXPIRED"
    || error.status === 404
    || error.status === 410
  )) return "ROOM_CLOSED"
  return error instanceof Error ? error.message : String(error)
}

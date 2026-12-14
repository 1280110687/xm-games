import { LanSignalingError, type LanRoomSession } from "./signaling-client"

const ROOM_REQUEST_RETRY_DELAY_MS = 900
const SIGNAL_POLL_FAST_MS = 500
const SIGNAL_POLL_BACKOFF_MAX_MS = 2_000
const SIGNAL_POLL_CONNECTED_MS = 8_000
const SIGNAL_POLL_HIDDEN_MS = 15_000
const SIGNAL_POLL_JITTER_RATIO = 0.2
const GUEST_RENEGOTIATION_RETRY_BASE_MS = 1_000
const GUEST_RENEGOTIATION_RETRY_JITTER_RATIO = 0.2
export const GUEST_RENEGOTIATION_MAX_RETRIES = 4

export type LanTurnGameErrorCode =
  | "UNSUPPORTED_BROWSER"
  | "ROOM_NOT_FOUND"
  | "ROOM_FULL"
  | "ROOM_EXPIRED"
  | "NETWORK_ERROR"
  | "CONNECTION_FAILED"
  | "GAME_MISMATCH"
  | "ENGINE_MISMATCH"
  | "INVALID_DICE"
  | "DESYNC"
  | "UNKNOWN"

export interface GuestRenegotiationOperation {
  negotiationId: string
  clientMessageId: string
  attempts: number
}

export function mapSignalingError(error: unknown): LanTurnGameErrorCode {
  if (error instanceof LanSignalingError) {
    if (error.code === "ROOM_NOT_FOUND") return "ROOM_NOT_FOUND"
    if (error.code === "ROOM_FULL") return "ROOM_FULL"
    if (error.code === "GAME_MISMATCH") return "GAME_MISMATCH"
    if (error.code === "ENGINE_MISMATCH") return "ENGINE_MISMATCH"
    if (error.code === "NETWORK_ERROR") return "NETWORK_ERROR"
    if (error.status === 401 || error.status === 404 || error.status === 410) return "ROOM_EXPIRED"
    if (error.retryable) return "NETWORK_ERROR"
  }
  return "UNKNOWN"
}

export function shouldRetainPendingRoomRequest(error: unknown): boolean {
  return error instanceof LanSignalingError && error.retryable
}

export async function openRoomWithSingleRetry<T>(
  openRoom: () => Promise<T>,
  isStillActive: () => boolean,
  waitForRetry: () => Promise<unknown> = () => new Promise(
    (resolve) => setTimeout(resolve, ROOM_REQUEST_RETRY_DELAY_MS),
  ),
): Promise<T> {
  try {
    return await openRoom()
  } catch (error) {
    if (!shouldRetainPendingRoomRequest(error) || !isStillActive()) throw error
    await waitForRetry()
    if (!isStillActive()) throw error
    return openRoom()
  }
}

export function shouldClearRoomSession(code: LanTurnGameErrorCode): boolean {
  return code === "ROOM_NOT_FOUND" || code === "ROOM_EXPIRED"
}

export function getSignalPollDelay(
  consecutiveEmptyPolls: number,
  options: {
    connected: boolean
    hidden: boolean
    random?: () => number
  },
): number {
  const random = options.random ?? Math.random
  const baseDelay = options.hidden
    ? SIGNAL_POLL_HIDDEN_MS
    : options.connected
      ? SIGNAL_POLL_CONNECTED_MS
      : Math.min(
          SIGNAL_POLL_FAST_MS * 2 ** Math.min(Math.max(consecutiveEmptyPolls, 0), 2),
          SIGNAL_POLL_BACKOFF_MAX_MS,
        )
  const jitter = Math.max(0, Math.min(1, random())) * SIGNAL_POLL_JITTER_RATIO
  return Math.round(baseDelay * (1 + jitter))
}

export function createGuestRenegotiationOperation(
  createId: () => string = () => crypto.randomUUID(),
): GuestRenegotiationOperation {
  return {
    negotiationId: createId(),
    clientMessageId: createId(),
    attempts: 0,
  }
}

export function recordGuestRenegotiationAttempt(
  operation: GuestRenegotiationOperation,
): GuestRenegotiationOperation {
  return { ...operation, attempts: operation.attempts + 1 }
}

export function shouldRetryGuestRenegotiation(failedAttempts: number): boolean {
  return Number.isSafeInteger(failedAttempts)
    && failedAttempts > 0
    && failedAttempts <= GUEST_RENEGOTIATION_MAX_RETRIES
}

export function getGuestRenegotiationRetryDelay(
  failedAttempts: number,
  random: () => number = Math.random,
): number {
  const retryNumber = Math.max(
    1,
    Math.min(GUEST_RENEGOTIATION_MAX_RETRIES, Math.floor(failedAttempts)),
  )
  const baseDelay = GUEST_RENEGOTIATION_RETRY_BASE_MS * 2 ** (retryNumber - 1)
  const jitter = Math.max(0, Math.min(1, random()))
    * GUEST_RENEGOTIATION_RETRY_JITTER_RATIO
  return Math.round(baseDelay * (1 + jitter))
}

export function waitForSignalPollDelay(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()

  return new Promise((resolve) => {
    const timeout = setTimeout(finish, delayMs)
    function finish() {
      clearTimeout(timeout)
      signal.removeEventListener("abort", finish)
      resolve()
    }
    signal.addEventListener("abort", finish, { once: true })
  })
}

export function shouldHostNegotiate(
  role: LanRoomSession["role"],
  remotePeerId: string | null,
): boolean {
  return role === "host" && Boolean(remotePeerId)
}

export function normalizeRoomCode(roomId: string): string {
  return roomId.replace(/\D/g, "").slice(0, 6)
}

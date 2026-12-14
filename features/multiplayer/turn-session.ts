import type { DiceCommit, DiceRoundResult } from "./dice"
import { canonicalizeJson, hashJson, type JsonValue } from "./crypto"
import { isLanMatchSeriesState, type LanMatchSeriesState } from "./match-series"
import type { LanRoomSession } from "./signaling-client"
import type { LanTurnGameAdapter } from "./turn-game"
import { diceRoundResultsMatch, isValidImmediatePreviousDiceResult } from "./dice-recovery"

const STORED_ROOM_ID_PATTERN = /^\d{6}$/u
const STORED_PEER_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/u
const STORED_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u

export type LanTurnGamePhase =
  | "idle"
  | "creating"
  | "waiting"
  | "connecting"
  | "ready"
  | "dice"
  | "syncing"
  | "playing"
  | "reconnecting"
  | "error"

export interface LanTurnGameDiceView {
  local: number | null
  remote: number | null
  round: number
  status: "committing" | "revealing" | "resolved" | "tied"
}

export interface PendingGameAction<State, Action> {
  actionId: string
  baseRevision: number
  action: Action
  state: State
  stateHash: string
}

export interface CachedAcknowledgement<Action> {
  actionId: string
  action: Action
  baseRevision: number
  messageId: string
  nextRevision: number
  nextStateHash: string
}

export interface DiceRuntime {
  round: number
  previousFinalizedResult: DiceRoundResult | null
  localCommit: DiceCommit | null
  commitments: Record<string, string>
  reveals: Record<string, string>
  revealSent: boolean
  resolving: boolean
  resultSent: boolean
  localResult: DiceRoundResult | null
  remoteResult: DiceRoundResult | null
  commitInitializing: boolean
  finalized: boolean
  resultAcknowledgedByRemote: boolean
}

interface StoredPendingGameAction {
  actionId: string
  baseRevision: number
  action: JsonValue
  state: JsonValue
  stateHash: string
}

interface StoredCachedAcknowledgement {
  actionId: string
  action: JsonValue
  baseRevision: number
  messageId: string
  nextRevision: number
  nextStateHash: string
}

export interface StoredLanTurnGameSession {
  version: 3
  session: LanRoomSession
  matchId: string
  remotePeerId: string | null
  phase: LanTurnGamePhase
  localReady: boolean
  remoteReady: boolean
  game: JsonValue
  revision: number
  firstPeerId: string | null
  diceRuntime: DiceRuntime | null
  dice: LanTurnGameDiceView | null
  pendingAction: StoredPendingGameAction | null
  acknowledgements: StoredCachedAcknowledgement[]
  matchSeries: LanMatchSeriesState | null
}

export interface RestoredLanTurnGameSession<State, Action> extends Omit<
  StoredLanTurnGameSession,
  "game" | "pendingAction" | "acknowledgements"
> {
  game: State
  pendingAction: PendingGameAction<State, Action> | null
  acknowledgements: CachedAcknowledgement<Action>[]
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isDiceRoundResult(value: unknown): value is DiceRoundResult {
  if (
    !isRecord(value)
    || !Number.isSafeInteger(value.round)
    || Number(value.round) <= 0
    || !isRecord(value.rolls)
    || (value.firstPlayerId !== null && typeof value.firstPlayerId !== "string")
    || typeof value.tied !== "boolean"
    || typeof value.proof !== "string"
    || !/^[a-f\d]{64}$/iu.test(value.proof)
  ) return false

  const rolls = Object.values(value.rolls)
  return rolls.length === 2 && rolls.every(
    (roll) => Number.isInteger(roll) && Number(roll) >= 1 && Number(roll) <= 6,
  )
}

function isDiceRuntime(value: unknown): value is DiceRuntime {
  if (!isRecord(value)) return false
  if (
    !Number.isSafeInteger(value.round)
    || Number(value.round) <= 0
    || !isRecord(value.commitments)
    || !isRecord(value.reveals)
    || typeof value.revealSent !== "boolean"
    || typeof value.resolving !== "boolean"
    || typeof value.resultSent !== "boolean"
    || typeof value.commitInitializing !== "boolean"
    || typeof value.finalized !== "boolean"
    || typeof value.resultAcknowledgedByRemote !== "boolean"
    || (
      value.previousFinalizedResult !== null
      && !isDiceRoundResult(value.previousFinalizedResult)
    )
    || (value.localResult !== null && !isDiceRoundResult(value.localResult))
    || (value.remoteResult !== null && !isDiceRoundResult(value.remoteResult))
  ) return false

  if (
    !Object.values(value.commitments).every(
      (commitment) => typeof commitment === "string" && /^[a-f\d]{64}$/iu.test(commitment),
    )
    || !Object.values(value.reveals).every(
      (nonce) => typeof nonce === "string" && /^[A-Za-z\d_-]+$/u.test(nonce),
    )
  ) return false

  if (value.localCommit === null) return true
  if (value.commitInitializing) return false
  return isRecord(value.localCommit)
    && value.localCommit.round === value.round
    && typeof value.localCommit.playerId === "string"
    && typeof value.localCommit.nonce === "string"
    && typeof value.localCommit.commitment === "string"
    && /^[A-Za-z\d_-]+$/u.test(value.localCommit.nonce)
    && /^[a-f\d]{64}$/iu.test(value.localCommit.commitment)
}

function isDiceView(value: unknown): value is LanTurnGameDiceView {
  return isRecord(value)
    && (value.local === null || (Number.isInteger(value.local) && Number(value.local) >= 1 && Number(value.local) <= 6))
    && (value.remote === null || (Number.isInteger(value.remote) && Number(value.remote) >= 1 && Number(value.remote) <= 6))
    && Number.isSafeInteger(value.round)
    && Number(value.round) > 0
    && ["committing", "revealing", "resolved", "tied"].includes(String(value.status))
}

function isLanPhase(value: unknown): value is LanTurnGamePhase {
  return [
    "idle",
    "creating",
    "waiting",
    "connecting",
    "ready",
    "dice",
    "syncing",
    "playing",
    "reconnecting",
    "error",
  ].includes(String(value))
}

function parsePendingGameAction<State, Action, Side extends string>(
  value: unknown,
  adapter: LanTurnGameAdapter<State, Action, Side>,
): PendingGameAction<State, Action> | null {
  if (
    !isRecord(value)
    || typeof value.actionId !== "string"
    || !Number.isSafeInteger(value.baseRevision)
    || Number(value.baseRevision) < 0
    || typeof value.stateHash !== "string"
    || !/^[a-f\d]{64}$/iu.test(value.stateHash)
  ) return null

  const action = adapter.parseAction(value.action)
  if (!action) return null
  const validated = adapter.validateAndRebuildSnapshot(
    value.state,
    Number(value.baseRevision) + 1,
  )
  if (!validated.ok) return null

  return {
    actionId: value.actionId,
    baseRevision: Number(value.baseRevision),
    action,
    state: validated.state,
    stateHash: value.stateHash,
  }
}

function parseCachedAcknowledgement<State, Action, Side extends string>(
  value: unknown,
  adapter: LanTurnGameAdapter<State, Action, Side>,
): CachedAcknowledgement<Action> | null {
  if (
    !isRecord(value)
    || typeof value.actionId !== "string"
    || !Number.isSafeInteger(value.baseRevision)
    || Number(value.baseRevision) < 0
    || typeof value.messageId !== "string"
    || value.nextRevision !== Number(value.baseRevision) + 1
    || typeof value.nextStateHash !== "string"
    || !/^[a-f\d]{64}$/iu.test(value.nextStateHash)
  ) return null

  const action = adapter.parseAction(value.action)
  if (!action) return null
  return {
    actionId: value.actionId,
    action,
    baseRevision: Number(value.baseRevision),
    messageId: value.messageId,
    nextRevision: Number(value.nextRevision),
    nextStateHash: value.nextStateHash,
  }
}

export async function parseStoredLanTurnGameSession<State, Action, Side extends string>(
  value: string,
  adapter: LanTurnGameAdapter<State, Action, Side>,
): Promise<RestoredLanTurnGameSession<State, Action> | null> {
  try {
    const parsed: unknown = JSON.parse(value)
    if (!isRecord(parsed) || parsed.version !== 3 || !isRecord(parsed.session)) return null
    if (
      parsed.session.gameId !== adapter.gameId
      || parsed.session.engineVersion !== adapter.engineVersion
      || typeof parsed.session.roomId !== "string"
      || !STORED_ROOM_ID_PATTERN.test(parsed.session.roomId)
      || typeof parsed.session.peerId !== "string"
      || !STORED_PEER_ID_PATTERN.test(parsed.session.peerId)
      || (parsed.session.role !== "host" && parsed.session.role !== "guest")
      || typeof parsed.session.token !== "string"
      || !STORED_TOKEN_PATTERN.test(parsed.session.token)
      || !Number.isSafeInteger(parsed.session.cursor)
      || Number(parsed.session.cursor) < 0
      || typeof parsed.session.expiresAt !== "string"
      || typeof parsed.matchId !== "string"
      || !isLanPhase(parsed.phase)
      || (
        parsed.remotePeerId !== null
        && (
          typeof parsed.remotePeerId !== "string"
          || !STORED_PEER_ID_PATTERN.test(parsed.remotePeerId)
        )
      )
      || !Number.isSafeInteger(parsed.revision)
      || Number(parsed.revision) < 0
      || (parsed.firstPeerId !== null && typeof parsed.firstPeerId !== "string")
      || typeof parsed.localReady !== "boolean"
      || typeof parsed.remoteReady !== "boolean"
      || !Number.isFinite(Date.parse(parsed.session.expiresAt))
    ) return null

    const revision = Number(parsed.revision)
    const validatedGame = adapter.validateAndRebuildSnapshot(parsed.game, revision)
    if (!validatedGame.ok || adapter.getRevision(validatedGame.state) !== revision) return null

    if (isRecord(parsed.diceRuntime)) {
      parsed.diceRuntime.commitInitializing = false
      if (!("previousFinalizedResult" in parsed.diceRuntime)) {
        parsed.diceRuntime.previousFinalizedResult = null
      }
      if (typeof parsed.diceRuntime.resultAcknowledgedByRemote !== "boolean") {
        parsed.diceRuntime.resultAcknowledgedByRemote = false
      }
      if (typeof parsed.diceRuntime.finalized !== "boolean") {
        const localResult = parsed.diceRuntime.localResult
        const remoteResult = parsed.diceRuntime.remoteResult
        parsed.diceRuntime.finalized = isRecord(localResult)
          && isRecord(remoteResult)
          && (
            (localResult.tied === true && remoteResult.tied === true)
            || parsed.firstPeerId !== null
          )
      }
    }

    if (
      (parsed.diceRuntime !== null && !isDiceRuntime(parsed.diceRuntime))
      || (parsed.dice !== null && !isDiceView(parsed.dice))
      || !Array.isArray(parsed.acknowledgements)
    ) return null

    let pendingAction = parsed.pendingAction === null
      ? null
      : parsePendingGameAction(parsed.pendingAction, adapter)
    if (parsed.pendingAction !== null && !pendingAction) return null
    if (pendingAction && pendingAction.baseRevision !== revision) return null

    const acknowledgements = parsed.acknowledgements.map((item) =>
      parseCachedAcknowledgement(item, adapter))
    if (acknowledgements.some((item) => item === null)) return null

    const session = parsed.session as unknown as LanRoomSession
    const remotePeerId = parsed.remotePeerId as string | null
    const firstPeerId = parsed.firstPeerId as string | null
    if (
      parsed.matchId !== session.roomId
      || remotePeerId === session.peerId
    ) return null
    const matchSeries = parsed.matchSeries
    if (
      (remotePeerId === null && matchSeries !== null)
      || (
        remotePeerId !== null
        && !isLanMatchSeriesState(matchSeries, [session.peerId, remotePeerId])
      )
    ) return null
    const validatedMatchSeries = matchSeries as LanMatchSeriesState | null
    if (validatedMatchSeries) {
      const outcome = adapter.getOutcome(validatedGame.state)
      if (
        (outcome.status === "playing" && validatedMatchSeries.settledGameNumber === validatedMatchSeries.gameNumber)
        || (validatedMatchSeries.pendingAdvance !== null && session.role !== "host")
      ) return null
      if (validatedMatchSeries.pendingAdvance) {
        if (
          outcome.status === "playing"
          || validatedMatchSeries.pendingAdvance.terminalRevision !== revision
        ) return null
        const terminalHash = await hashJson(adapter.encodeSnapshot(validatedGame.state))
        if (terminalHash !== validatedMatchSeries.pendingAdvance.terminalStateHash) return null
      }
    }
    if (
      firstPeerId !== null
      && firstPeerId !== session.peerId
      && firstPeerId !== remotePeerId
    ) return null

    const diceRuntime = parsed.diceRuntime as DiceRuntime | null
    if (diceRuntime !== null) {
      const players = [session.peerId, remotePeerId].filter(
        (peerId): peerId is string => Boolean(peerId),
      )
      if (players.length !== 2 || new Set(players).size !== 2) return null
      const storedIds = new Set([
        ...Object.keys(diceRuntime.commitments),
        ...Object.keys(diceRuntime.reveals),
      ])
      if ([...storedIds].some((peerId) => !players.includes(peerId))) return null
      for (const result of [diceRuntime.localResult, diceRuntime.remoteResult]) {
        if (!result) continue
        if (
          result.round !== diceRuntime.round
          || Object.keys(result.rolls).length !== 2
          || !players.every((peerId) => Object.hasOwn(result.rolls, peerId))
        ) return null
      }
      if (
        diceRuntime.previousFinalizedResult !== null
        && !isValidImmediatePreviousDiceResult(
          diceRuntime.round,
          diceRuntime.previousFinalizedResult,
          players as [string, string],
        )
      ) return null
      if (diceRuntime.resultAcknowledgedByRemote && !diceRuntime.localResult) return null
      if (diceRuntime.finalized) {
        const localResult = diceRuntime.localResult
        const remoteResult = diceRuntime.remoteResult
        if (
          !localResult
          || !remoteResult
          || !diceRoundResultsMatch(localResult, remoteResult, players)
        ) return null

        const [firstId, secondId] = players
        if (localResult.tied) {
          if (
            firstPeerId !== null
            || localResult.firstPlayerId !== null
            || localResult.rolls[firstId] !== localResult.rolls[secondId]
          ) return null
        } else {
          const resolvedFirstId = localResult.firstPlayerId
          if (
            !resolvedFirstId
            || !players.includes(resolvedFirstId)
            || (firstPeerId !== null && firstPeerId !== resolvedFirstId)
            || (
              diceRuntime.resultAcknowledgedByRemote
              && firstPeerId !== resolvedFirstId
            )
          ) return null
          const otherPeerId = resolvedFirstId === firstId ? secondId : firstId
          if (localResult.rolls[resolvedFirstId] <= localResult.rolls[otherPeerId]) return null
        }
      }
      if (
        diceRuntime.localCommit
        && (
          diceRuntime.localCommit.playerId !== session.peerId
          || diceRuntime.commitments[session.peerId] !== diceRuntime.localCommit.commitment
          || (
            diceRuntime.revealSent
            && diceRuntime.reveals[session.peerId] !== diceRuntime.localCommit.nonce
          )
        )
      ) return null
    }
    if (firstPeerId !== null && !diceRuntime?.finalized) return null

    if (pendingAction) {
      if (!firstPeerId) return null
      const localSide = firstPeerId === session.peerId
        ? adapter.firstSide
        : adapter.secondSide
      const rebuiltPending = adapter.applyAction(
        validatedGame.state,
        pendingAction.action,
        localSide,
      )
      if (
        !rebuiltPending.ok
        || adapter.getRevision(rebuiltPending.state) !== revision + 1
      ) return null

      const rebuiltSnapshot = adapter.encodeSnapshot(rebuiltPending.state)
      const storedPendingSnapshot = adapter.encodeSnapshot(pendingAction.state)
      if (canonicalizeJson(rebuiltSnapshot) !== canonicalizeJson(storedPendingSnapshot)) {
        return null
      }

      const rebuiltHash = await hashJson(rebuiltSnapshot)
      if (rebuiltHash !== pendingAction.stateHash.toLowerCase()) return null
      pendingAction = {
        ...pendingAction,
        state: rebuiltPending.state,
        stateHash: rebuiltHash,
      }
    }

    const stored = parsed as unknown as StoredLanTurnGameSession
    return {
      ...stored,
      session,
      remotePeerId,
      firstPeerId,
      game: validatedGame.state,
      pendingAction,
      acknowledgements: acknowledgements as CachedAcknowledgement<Action>[],
      diceRuntime,
      dice: parsed.dice as LanTurnGameDiceView | null,
      matchSeries: validatedMatchSeries,
    }
  } catch {
    return null
  }
}

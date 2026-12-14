import type { LanRoomSession, LanSignalMessage } from "../multiplayer/signaling-client"
import { cloneBingoCards } from "./cards"
import {
  canStartBingoLanGame,
  connectBingoLanPlayer,
  createBingoLanHostState,
  disconnectBingoLanPlayer,
  drawBingoLanNumber,
  finishBingoLanSettlement,
  resetBingoLanRound,
  setBingoLanPlayerReady,
  startBingoLanGame,
  submitBingoLanClaim,
  toBingoLanPublicState,
  type BingoLanHostState,
} from "./lan-game"
import {
  createBingoLanMessage,
  parseBingoLanMessage,
  type BingoLanMessage,
  type BingoLanRejectCode,
} from "./lan-protocol"
import {
  BINGO_LAN_DATA_CHANNEL_LABEL,
  BINGO_LAN_HOST_STORAGE_KEY,
  DATA_HEARTBEAT_MS,
  DATA_TIMEOUT_MS,
  signalingClient,
  createId,
  readHostStorage,
  type StoredHostSession,
  getIceServers,
  waitFor,
  signalPollDelay,
  signalDescription,
  signalCandidate,
  icePayload,
  sendChannelMessage,
  terminalSignalError,
} from "./lan-transport"

export type BingoLanHostStatus =
  | "idle"
  | "creating"
  | "waiting"
  | "active"
  | "closed"
  | "error"

export interface BingoLanHostCallbacks {
  onState: (state: BingoLanHostState | null) => void
  onStatus: (status: BingoLanHostStatus) => void
  onError: (error: string) => void
}

interface HostPeer {
  signalPeerId: string
  negotiationId: string
  peerConnection: RTCPeerConnection
  channel: RTCDataChannel | null
  playerId: string | null
  pendingCandidates: RTCIceCandidateInit[]
  remoteDescriptionSet: boolean
  heartbeatTimer: ReturnType<typeof setInterval> | null
  lastInboundAt: number
  closing: boolean
}

export class BingoLanHostController {
  private callbacks: BingoLanHostCallbacks
  private readonly client = signalingClient()
  private session: LanRoomSession | null = null
  private state: BingoLanHostState | null = null
  private pollAbort: AbortController | null = null
  private settlementTimer: ReturnType<typeof setTimeout> | null = null
  private readonly peersBySignalId = new Map<string, HostPeer>()
  private readonly peersByPlayerId = new Map<string, HostPeer>()
  private disposed = false

  constructor(callbacks: BingoLanHostCallbacks) {
    this.callbacks = callbacks
  }

  setCallbacks(callbacks: BingoLanHostCallbacks): void {
    this.callbacks = callbacks
  }

  get currentState(): BingoLanHostState | null {
    return this.state
  }

  get canStart(): boolean {
    return this.state ? canStartBingoLanGame(this.state) : false
  }

  restore(): boolean {
    if (typeof window === "undefined" || typeof RTCPeerConnection === "undefined") return false
    const stored = readHostStorage()
    if (!stored) return false

    this.session = stored.session
    this.state = {
      ...stored.state,
      players: stored.state.phase === "lobby" ? [] : stored.state.players.map((player) => ({
        ...player,
        cards: cloneBingoCards(player.cards),
        connected: false,
      })),
    }
    this.emitState()
    this.scheduleSettlement()
    this.callbacks.onStatus("waiting")
    this.startSignalLoop()
    return true
  }

  async createRoom(): Promise<void> {
    if (this.session) return
    this.callbacks.onError("")
    this.callbacks.onStatus("creating")
    try {
      const session = await this.client.createRoom()
      if (this.disposed) return
      this.session = session
      this.state = createBingoLanHostState(session.roomId, createId())
      this.persist()
      this.emitState()
      this.callbacks.onStatus("waiting")
      this.startSignalLoop()
    } catch (error) {
      this.callbacks.onError(error instanceof Error ? error.message : String(error))
      this.callbacks.onStatus("error")
    }
  }

  startGame(): boolean {
    if (!this.state) return false
    const transition = startBingoLanGame(this.state)
    if (!transition.ok) return false
    this.commitState(transition.state)
    return true
  }

  drawNumber(number: number): boolean {
    if (!this.state) return false
    const transition = drawBingoLanNumber(this.state, number)
    if (!transition.ok) return false
    this.commitState(transition.state)
    return true
  }

  resetRound(): void {
    if (!this.state) return
    this.commitState(resetBingoLanRound(this.state, createId()))
  }

  async closeRoom(): Promise<void> {
    const session = this.session
    this.sendRejectionToAll("ROOM_CLOSED", "ROOM_CLOSED")
    // Give the reliable data channels a brief opportunity to deliver the terminal
    // message before their peer connections are closed. Without this grace period,
    // a guest can observe the channel close first and start an unnecessary reconnect.
    await waitFor(150)
    this.stopRuntime(true)
    this.session = null
    this.state = null
    try {
      sessionStorage.removeItem(BINGO_LAN_HOST_STORAGE_KEY)
    } catch {
      // Session cleanup remains best-effort when storage is unavailable.
    }
    this.emitState()
    this.callbacks.onStatus("closed")
    if (session) {
      try {
        await this.client.leaveRoom(session)
      } catch {
        // A room that already expired is closed from the user's perspective.
      }
    }
  }

  dispose(): void {
    this.disposed = true
    this.stopRuntime(true)
  }

  private emitState(): void {
    this.callbacks.onState(this.state)
  }

  private persist(): void {
    if (!this.session || !this.state) return
    try {
      sessionStorage.setItem(BINGO_LAN_HOST_STORAGE_KEY, JSON.stringify({
        version: 1,
        session: this.session,
        state: this.state,
      } satisfies StoredHostSession))
    } catch {
      // The live room remains usable when sessionStorage is unavailable.
    }
  }

  private commitState(state: BingoLanHostState, broadcast = true): void {
    this.state = state
    this.persist()
    this.emitState()
    this.scheduleSettlement()
    if (state.players.some((player) => player.connected)) {
      this.callbacks.onStatus("active")
    } else {
      this.callbacks.onStatus("waiting")
    }
    if (broadcast) this.broadcastState()
  }

  private scheduleSettlement(): void {
    if (this.settlementTimer !== null) clearTimeout(this.settlementTimer)
    this.settlementTimer = null
    if (!this.state || this.state.phase !== "settling" || this.state.settlementDeadline === null) {
      return
    }

    const delay = Math.max(0, this.state.settlementDeadline - Date.now())
    this.settlementTimer = setTimeout(() => {
      this.settlementTimer = null
      if (!this.state) return
      const transition = finishBingoLanSettlement(this.state, Date.now())
      if (transition.ok) this.commitState(transition.state)
    }, delay + 10)
  }

  private startSignalLoop(): void {
    this.pollAbort?.abort()
    const session = this.session
    if (!session) return
    const controller = new AbortController()
    this.pollAbort = controller
    void this.runSignalLoop(session, controller.signal)
  }

  private async runSignalLoop(session: LanRoomSession, signal: AbortSignal): Promise<void> {
    let cursor = session.cursor
    while (!signal.aborted && !this.disposed && this.session?.peerId === session.peerId) {
      try {
        const response = await this.client.pollSignals(session, cursor, 5_000, signal)
        if (signal.aborted) return
        cursor = response.cursor
        this.session = { ...session, cursor, expiresAt: response.expiresAt }
        session = this.session
        this.persist()
        for (const message of response.messages) {
          await this.handleHostSignal(message)
        }
        if (response.messages.length === 0) await waitFor(signalPollDelay(), signal)
      } catch (error) {
        if (signal.aborted) return
        if (terminalSignalError(error)) {
          this.callbacks.onError(error instanceof Error ? error.message : String(error))
          this.callbacks.onStatus("closed")
          this.stopRuntime(true)
          this.session = null
          return
        }
        this.callbacks.onError(error instanceof Error ? error.message : String(error))
        await waitFor(2_000, signal)
      }
    }
  }

  private async handleHostSignal(message: LanSignalMessage): Promise<void> {
    if (message.fromRole !== "guest") return
    if (message.type === "renegotiate") {
      await this.beginPeerNegotiation(message.fromPeerId, message.negotiationId)
      return
    }

    const peer = this.peersBySignalId.get(message.fromPeerId)
    if (!peer || peer.negotiationId !== message.negotiationId || peer.closing) return
    try {
      if (message.type === "answer") {
        const description = signalDescription(message)
        if (!description) return
        await peer.peerConnection.setRemoteDescription(description)
        peer.remoteDescriptionSet = true
        await this.flushHostCandidates(peer)
      } else if (message.type === "ice") {
        const candidate = signalCandidate(message)
        if (!candidate) return
        if (peer.remoteDescriptionSet) {
          await peer.peerConnection.addIceCandidate(candidate)
        } else {
          peer.pendingCandidates.push(candidate)
        }
      } else if (message.type === "ice-complete" && peer.remoteDescriptionSet) {
        await peer.peerConnection.addIceCandidate(null)
      }
    } catch {
      this.closeHostPeer(peer, true)
    }
  }

  private async beginPeerNegotiation(signalPeerId: string, negotiationId: string): Promise<void> {
    if (!this.session) return
    const previous = this.peersBySignalId.get(signalPeerId)
    if (previous) this.closeHostPeer(previous, false)

    const peerConnection = new RTCPeerConnection({ iceServers: getIceServers() })
    const peer: HostPeer = {
      signalPeerId,
      negotiationId,
      peerConnection,
      channel: null,
      playerId: null,
      pendingCandidates: [],
      remoteDescriptionSet: false,
      heartbeatTimer: null,
      lastInboundAt: Date.now(),
      closing: false,
    }
    this.peersBySignalId.set(signalPeerId, peer)

    peerConnection.addEventListener("icecandidate", (event) => {
      if (peer.closing || !this.session) return
      void this.client.sendSignal(
        this.session,
        event.candidate ? "ice" : "ice-complete",
        event.candidate ? icePayload(event.candidate) : {},
        negotiationId,
      ).catch(() => this.closeHostPeer(peer, true))
    })
    peerConnection.addEventListener("connectionstatechange", () => {
      if (
        peerConnection.connectionState === "failed"
        || peerConnection.connectionState === "closed"
      ) this.closeHostPeer(peer, true)
    })

    const channel = peerConnection.createDataChannel(BINGO_LAN_DATA_CHANNEL_LABEL, { ordered: true })
    this.attachHostChannel(peer, channel)

    try {
      const offer = await peerConnection.createOffer()
      await peerConnection.setLocalDescription(offer)
      if (!this.session || peer.closing) return
      await this.client.sendSignal(
        this.session,
        "offer",
        { sdp: offer.sdp ?? "" },
        negotiationId,
      )
    } catch {
      this.closeHostPeer(peer, true)
    }
  }

  private attachHostChannel(peer: HostPeer, channel: RTCDataChannel): void {
    if (channel.label !== BINGO_LAN_DATA_CHANNEL_LABEL || !channel.ordered) {
      channel.close()
      this.closeHostPeer(peer, true)
      return
    }
    peer.channel = channel
    channel.addEventListener("message", (event) => {
      peer.lastInboundAt = Date.now()
      try {
        const message = parseBingoLanMessage(event.data)
        this.handleGuestMessage(peer, message)
      } catch {
        this.sendHostMessage(peer, "host.reject", {
          code: "INVALID_MESSAGE",
          message: "INVALID_MESSAGE",
        })
      }
    })
    channel.addEventListener("close", () => this.closeHostPeer(peer, true))
    channel.addEventListener("error", () => this.closeHostPeer(peer, true))
    channel.addEventListener("open", () => {
      peer.lastInboundAt = Date.now()
      if (peer.heartbeatTimer !== null) clearInterval(peer.heartbeatTimer)
      peer.heartbeatTimer = setInterval(() => {
        if (Date.now() - peer.lastInboundAt >= DATA_TIMEOUT_MS) {
          this.closeHostPeer(peer, true)
          return
        }
        this.sendHostMessage(peer, "peer.ping", { nonce: createId() })
      }, DATA_HEARTBEAT_MS)
    })
  }

  private handleGuestMessage(peer: HostPeer, message: BingoLanMessage): void {
    if (!this.session || !this.state) return
    if (message.type === "guest.hello") {
      if (message.senderId !== message.payload.playerId) return
      const transition = connectBingoLanPlayer(this.state, message.payload)
      if (!transition.ok) {
        const code = transition.code === "ROOM_FULL"
          ? "ROOM_FULL"
          : transition.code === "ROOM_LOCKED"
            ? "ROOM_LOCKED"
            : "NICKNAME_TAKEN"
        this.rejectAndClose(peer, code, transition.code)
        return
      }

      const previousPeer = this.peersByPlayerId.get(message.payload.playerId)
      if (previousPeer && previousPeer !== peer) this.closeHostPeer(previousPeer, false)
      peer.playerId = message.payload.playerId
      this.peersByPlayerId.set(message.payload.playerId, peer)
      this.commitState(transition.state, false)
      this.sendHostMessage(peer, "host.accept", {
        state: toBingoLanPublicState(transition.state),
      })
      this.broadcastState()
      return
    }

    if (!peer.playerId || message.senderId !== peer.playerId) return
    if (message.type === "guest.lobby") {
      const transition = setBingoLanPlayerReady(
        this.state,
        peer.playerId,
        message.payload.cards,
        message.payload.ready,
      )
      if (transition.ok) {
        this.commitState(transition.state)
      } else {
        this.sendHostMessage(peer, "host.reject", {
          code: transition.code === "ROOM_LOCKED" ? "ROOM_LOCKED" : "INVALID_CARDS",
          message: transition.code,
        })
      }
    } else if (message.type === "guest.claim") {
      const transition = submitBingoLanClaim(this.state, {
        playerId: peer.playerId,
        ...message.payload,
      })
      if (transition.ok) this.commitState(transition.state)
    } else if (message.type === "guest.leave") {
      const next = disconnectBingoLanPlayer(this.state, peer.playerId, true)
      this.commitState(next)
      this.closeHostPeer(peer, false)
    } else if (message.type === "peer.pong") {
      peer.lastInboundAt = Date.now()
    }
  }

  private sendHostMessage<Type extends "host.accept" | "host.reject" | "host.state" | "peer.ping">(
    peer: HostPeer,
    type: Type,
    payload: Parameters<typeof createBingoLanMessage<Type>>[2],
  ): boolean {
    if (!this.session || !peer.channel) return false
    return sendChannelMessage(
      peer.channel,
      createBingoLanMessage(type, this.session.peerId, payload),
    )
  }

  private broadcastState(): void {
    if (!this.state) return
    const state = toBingoLanPublicState(this.state)
    for (const peer of this.peersByPlayerId.values()) {
      this.sendHostMessage(peer, "host.state", { state })
    }
  }

  private sendRejectionToAll(code: BingoLanRejectCode, message: string): void {
    for (const peer of this.peersByPlayerId.values()) {
      this.sendHostMessage(peer, "host.reject", { code, message })
    }
  }

  private rejectAndClose(peer: HostPeer, code: BingoLanRejectCode, message: string): void {
    this.sendHostMessage(peer, "host.reject", { code, message })
    setTimeout(() => this.closeHostPeer(peer, false), 100)
  }

  private async flushHostCandidates(peer: HostPeer): Promise<void> {
    const candidates = peer.pendingCandidates.splice(0)
    for (const candidate of candidates) {
      await peer.peerConnection.addIceCandidate(candidate)
    }
  }

  private closeHostPeer(peer: HostPeer, markDisconnected: boolean): void {
    if (peer.closing) return
    peer.closing = true
    if (peer.heartbeatTimer !== null) clearInterval(peer.heartbeatTimer)
    peer.heartbeatTimer = null
    this.peersBySignalId.delete(peer.signalPeerId)
    if (peer.playerId && this.peersByPlayerId.get(peer.playerId) === peer) {
      this.peersByPlayerId.delete(peer.playerId)
      if (markDisconnected && this.state) {
        this.commitState(disconnectBingoLanPlayer(this.state, peer.playerId))
      }
    }
    try {
      peer.channel?.close()
      peer.peerConnection.close()
    } catch {
      // Closing an already-closed WebRTC peer is safe to ignore.
    }
  }

  private stopRuntime(closePeers: boolean): void {
    this.pollAbort?.abort()
    this.pollAbort = null
    if (this.settlementTimer !== null) clearTimeout(this.settlementTimer)
    this.settlementTimer = null
    if (closePeers) {
      for (const peer of [...this.peersBySignalId.values()]) {
        this.closeHostPeer(peer, false)
      }
      this.peersBySignalId.clear()
      this.peersByPlayerId.clear()
    }
  }
}

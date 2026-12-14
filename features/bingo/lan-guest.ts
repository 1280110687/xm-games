import { LanSignalingError, type LanRoomSession } from "../multiplayer/signaling-client"
import { cloneBingoCards, isBingoCard, type BingoCard } from "./cards"
import type { BingoLanPublicState } from "./lan-game"
import { createBingoLanMessage, parseBingoLanMessage, type BingoLanMessage } from "./lan-protocol"
import {
  BINGO_LAN_DATA_CHANNEL_LABEL,
  BINGO_LAN_GUEST_STORAGE_KEY,
  SIGNAL_RELEASE_DELAY_MS,
  signalingClient,
  createId,
  readGuestStorage,
  getIceServers,
  waitFor,
  signalPollDelay,
  signalDescription,
  signalCandidate,
  icePayload,
  sendChannelMessage,
  terminalSignalError,
  guestFacingSignalingError,
  type BingoLanGuestProfile,
} from "./lan-transport"

export type BingoLanGuestStatus =
  | "idle"
  | "joining"
  | "waiting"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "closed"
  | "error"

export interface BingoLanGuestCallbacks {
  onProfile: (profile: BingoLanGuestProfile | null) => void
  onRoom: (room: BingoLanPublicState | null) => void
  onStatus: (status: BingoLanGuestStatus) => void
  onError: (error: string) => void
}

export class BingoLanGuestController {
  private callbacks: BingoLanGuestCallbacks
  private readonly client = signalingClient()
  private profile: BingoLanGuestProfile | null = null
  private room: BingoLanPublicState | null = null
  private signalSession: LanRoomSession | null = null
  private peerConnection: RTCPeerConnection | null = null
  private channel: RTCDataChannel | null = null
  private connectAbort: AbortController | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private disconnectTimer: ReturnType<typeof setTimeout> | null = null
  private connectionEpoch = 0
  private accepted = false
  private manualClose = false
  private disposed = false

  constructor(callbacks: BingoLanGuestCallbacks) {
    this.callbacks = callbacks
  }

  setCallbacks(callbacks: BingoLanGuestCallbacks): void {
    this.callbacks = callbacks
  }

  get currentProfile(): BingoLanGuestProfile | null {
    return this.profile
  }

  get currentRoom(): BingoLanPublicState | null {
    return this.room
  }

  restore(roomId: string): boolean {
    if (typeof window === "undefined" || typeof RTCPeerConnection === "undefined") return false
    const profile = readGuestStorage()
    if (!profile || (roomId && profile.roomId !== roomId)) return false
    this.profile = { ...profile, cards: cloneBingoCards(profile.cards) }
    this.callbacks.onProfile(this.profile)
    this.manualClose = false
    this.beginConnection("reconnecting")
    return true
  }

  join(roomId: string, nickname: string, cards: readonly BingoCard[]): boolean {
    const normalizedRoom = roomId.replace(/\D/gu, "").slice(0, 6)
    const normalizedNickname = nickname.trim().replace(/\s+/gu, " ")
    if (
      normalizedRoom.length !== 6
      || normalizedNickname.length === 0
      || Array.from(normalizedNickname).length > 16
      || cards.length < 1
      || cards.length > 4
      || cards.some((card) => !isBingoCard(card))
    ) return false

    this.profile = {
      roomId: normalizedRoom,
      playerId: createId(),
      nickname: normalizedNickname,
      cards: cloneBingoCards(cards),
      ready: false,
    }
    this.persistProfile()
    this.callbacks.onProfile(this.profile)
    this.callbacks.onError("")
    this.manualClose = false
    this.beginConnection("joining")
    return true
  }

  replaceCards(cards: readonly BingoCard[]): boolean {
    if (
      !this.profile
      || cards.length > 4
      || cards.some((card) => !isBingoCard(card))
      || this.profile.ready
      || (this.room && this.room.phase !== "lobby")
    ) return false
    this.profile = { ...this.profile, cards: cloneBingoCards(cards) }
    this.persistProfile()
    this.callbacks.onProfile(this.profile)
    this.sendGuestMessage("guest.lobby", { cards: this.profile.cards, ready: false })
    return true
  }

  setReady(ready: boolean): boolean {
    if (
      !this.profile
      || !this.room
      || this.room.phase !== "lobby"
      || (ready && this.profile.cards.length === 0)
    ) return false
    this.profile = { ...this.profile, ready }
    this.persistProfile()
    this.callbacks.onProfile(this.profile)
    return this.sendGuestMessage("guest.lobby", {
      cards: this.profile.cards,
      ready,
    })
  }

  submitClaim(cardId: string): boolean {
    if (!this.profile || !this.room || this.room.drawRevision <= 0) return false
    return this.sendGuestMessage("guest.claim", {
      roundId: this.room.roundId,
      drawRevision: this.room.drawRevision,
      cardId,
    })
  }

  leave(): void {
    this.manualClose = true
    this.sendGuestMessage("guest.leave", {})
    this.stopConnection(true)
    this.profile = null
    this.room = null
    this.clearStoredProfile()
    this.callbacks.onProfile(null)
    this.callbacks.onRoom(null)
    this.callbacks.onError("")
    this.callbacks.onStatus("idle")
  }

  retry(): void {
    if (!this.profile) return
    this.manualClose = false
    this.beginConnection("reconnecting")
  }

  dispose(): void {
    this.disposed = true
    this.manualClose = true
    this.stopConnection(true)
  }

  private clearStoredProfile(): void {
    try {
      sessionStorage.removeItem(BINGO_LAN_GUEST_STORAGE_KEY)
    } catch {
      // Session cleanup remains best-effort.
    }
  }

  private persistProfile(): void {
    if (!this.profile) return
    try {
      sessionStorage.setItem(BINGO_LAN_GUEST_STORAGE_KEY, JSON.stringify(this.profile))
    } catch {
      // The current tab remains usable when sessionStorage is unavailable.
    }
  }

  private beginConnection(initialStatus: BingoLanGuestStatus): void {
    this.stopConnection(true)
    if (!this.profile || this.disposed) return
    this.connectionEpoch += 1
    const epoch = this.connectionEpoch
    const controller = new AbortController()
    this.connectAbort = controller
    this.accepted = false
    this.callbacks.onStatus(initialStatus)
    void this.connectProfile(this.profile, epoch, controller.signal)
  }

  private async connectProfile(
    profile: BingoLanGuestProfile,
    epoch: number,
    signal: AbortSignal,
  ): Promise<void> {
    const requestId = createId()
    let session: LanRoomSession
    while (!signal.aborted && this.isCurrent(epoch)) {
      try {
        session = await this.client.joinRoom(profile.roomId, requestId)
        break
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof LanSignalingError && error.code === "ROOM_FULL") {
          this.callbacks.onStatus("waiting")
          await waitFor(1_200, signal)
          continue
        }
        this.callbacks.onError(guestFacingSignalingError(error))
        if (terminalSignalError(error)) this.clearStoredProfile()
        this.callbacks.onStatus(terminalSignalError(error) ? "closed" : "error")
        return
      }
    }
    if (signal.aborted || !this.isCurrent(epoch) || !session!) return

    this.signalSession = session
    this.callbacks.onStatus("connecting")
    const negotiationId = createId()
    const peerConnection = new RTCPeerConnection({ iceServers: getIceServers() })
    this.peerConnection = peerConnection
    const pendingCandidates: RTCIceCandidateInit[] = []
    let remoteDescriptionSet = false

    peerConnection.addEventListener("datachannel", (event) => {
      if (this.isCurrent(epoch)) this.attachGuestChannel(event.channel, epoch)
    })
    peerConnection.addEventListener("icecandidate", (event) => {
      if (!this.isCurrent(epoch) || !this.signalSession) return
      void this.client.sendSignal(
        this.signalSession,
        event.candidate ? "ice" : "ice-complete",
        event.candidate ? icePayload(event.candidate) : {},
        negotiationId,
      ).catch(() => this.scheduleReconnect())
    })
    peerConnection.addEventListener("connectionstatechange", () => {
      if (!this.isCurrent(epoch)) return
      if (peerConnection.connectionState === "connected") {
        if (this.disconnectTimer !== null) clearTimeout(this.disconnectTimer)
        this.disconnectTimer = null
      } else if (peerConnection.connectionState === "disconnected") {
        if (this.disconnectTimer !== null) clearTimeout(this.disconnectTimer)
        this.disconnectTimer = setTimeout(() => {
          if (peerConnection.connectionState === "disconnected") this.scheduleReconnect()
        }, 5_000)
      } else if (
        peerConnection.connectionState === "failed"
        || peerConnection.connectionState === "closed"
      ) {
        this.scheduleReconnect()
      }
    })

    try {
      await this.client.sendSignal(session, "renegotiate", {}, negotiationId)
    } catch (error) {
      if (this.isCurrent(epoch)) {
        this.callbacks.onError(guestFacingSignalingError(error))
        this.scheduleReconnect()
      }
      return
    }

    let cursor = session.cursor
    while (!signal.aborted && this.isCurrent(epoch) && !this.accepted) {
      try {
        const response = await this.client.pollSignals(session, cursor, 5_000, signal)
        cursor = response.cursor
        this.signalSession = { ...session, cursor, expiresAt: response.expiresAt }
        session = this.signalSession
        for (const message of response.messages) {
          if (message.fromRole !== "host" || message.negotiationId !== negotiationId) continue
          if (message.type === "offer") {
            const description = signalDescription(message)
            if (!description) continue
            await peerConnection.setRemoteDescription(description)
            remoteDescriptionSet = true
            for (const candidate of pendingCandidates.splice(0)) {
              await peerConnection.addIceCandidate(candidate)
            }
            const answer = await peerConnection.createAnswer()
            await peerConnection.setLocalDescription(answer)
            await this.client.sendSignal(
              session,
              "answer",
              { sdp: answer.sdp ?? "" },
              negotiationId,
            )
          } else if (message.type === "ice") {
            const candidate = signalCandidate(message)
            if (!candidate) continue
            if (remoteDescriptionSet) {
              await peerConnection.addIceCandidate(candidate)
            } else {
              pendingCandidates.push(candidate)
            }
          } else if (message.type === "ice-complete" && remoteDescriptionSet) {
            await peerConnection.addIceCandidate(null)
          }
        }
        if (response.messages.length === 0) await waitFor(signalPollDelay(), signal)
      } catch (error) {
        if (signal.aborted) return
        if (terminalSignalError(error)) {
          this.callbacks.onError(guestFacingSignalingError(error))
          this.clearStoredProfile()
          this.callbacks.onStatus("closed")
          return
        }
        await waitFor(1_500, signal)
      }
    }
  }

  private attachGuestChannel(channel: RTCDataChannel, epoch: number): void {
    if (channel.label !== BINGO_LAN_DATA_CHANNEL_LABEL || !channel.ordered) {
      channel.close()
      this.scheduleReconnect()
      return
    }
    this.channel = channel
    channel.addEventListener("open", () => {
      if (!this.profile || !this.isCurrent(epoch)) return
      this.sendGuestMessage("guest.hello", {
        playerId: this.profile.playerId,
        nickname: this.profile.nickname,
      })
    })
    channel.addEventListener("message", (event) => {
      if (!this.isCurrent(epoch)) return
      try {
        this.handleHostMessage(parseBingoLanMessage(event.data))
      } catch {
        this.callbacks.onError("INVALID_MESSAGE")
      }
    })
    const reconnect = () => {
      if (this.isCurrent(epoch) && this.channel === channel) this.scheduleReconnect()
    }
    channel.addEventListener("close", reconnect)
    channel.addEventListener("error", reconnect)
    if (channel.readyState === "open" && this.profile) {
      this.sendGuestMessage("guest.hello", {
        playerId: this.profile.playerId,
        nickname: this.profile.nickname,
      })
    }
  }

  private handleHostMessage(message: BingoLanMessage): void {
    if (!this.profile) return
    if (message.type === "host.accept") {
      this.accepted = true
      this.room = message.payload.state
      this.callbacks.onRoom(this.room)
      this.callbacks.onError("")
      this.callbacks.onStatus("connected")
      if (this.profile.roundId !== this.room.roundId) {
        this.profile = {
          ...this.profile,
          roundId: this.room.roundId,
          ready: this.room.phase === "lobby" ? false : this.profile.ready,
        }
        this.persistProfile()
        this.callbacks.onProfile(this.profile)
      }
      if (this.room.phase === "lobby") {
        this.sendGuestMessage("guest.lobby", {
          cards: this.profile.cards,
          ready: this.profile.ready,
        })
      }
      void this.releaseSignalSeat()
    } else if (message.type === "host.state") {
      const previousPhase = this.room?.phase
      this.room = message.payload.state
      this.callbacks.onRoom(this.room)
      const player = this.room.players.find((candidate) => candidate.playerId === this.profile?.playerId)
      if (this.room.phase === "lobby" && previousPhase && previousPhase !== "lobby") {
        this.profile = { ...this.profile, ready: false, roundId: this.room.roundId }
        this.persistProfile()
        this.callbacks.onProfile(this.profile)
      } else if (this.room.phase === "lobby" && player && player.ready !== this.profile.ready) {
        this.profile = { ...this.profile, ready: player.ready }
        this.persistProfile()
        this.callbacks.onProfile(this.profile)
      }
    } else if (message.type === "host.reject") {
      this.callbacks.onError(message.payload.message)
      if (message.payload.code === "ROOM_CLOSED") this.clearStoredProfile()
      this.callbacks.onStatus(message.payload.code === "ROOM_CLOSED" ? "closed" : "error")
      this.manualClose = true
      this.stopConnection(true)
    } else if (message.type === "peer.ping") {
      this.sendGuestMessage("peer.pong", { nonce: message.payload.nonce })
    }
  }

  private sendGuestMessage<Type extends
    | "guest.hello"
    | "guest.lobby"
    | "guest.claim"
    | "guest.leave"
    | "peer.pong"
  >(
    type: Type,
    payload: Parameters<typeof createBingoLanMessage<Type>>[2],
  ): boolean {
    if (!this.profile || !this.channel) return false
    return sendChannelMessage(
      this.channel,
      createBingoLanMessage(type, this.profile.playerId, payload),
    )
  }

  private async releaseSignalSeat(): Promise<void> {
    const session = this.signalSession
    if (!session) return
    await waitFor(SIGNAL_RELEASE_DELAY_MS)
    if (this.signalSession?.peerId !== session.peerId || !this.accepted) return
    this.connectAbort?.abort()
    this.signalSession = null
    await waitFor(150)
    try {
      await this.client.leaveRoom(session)
    } catch {
      // The point-to-point connection remains valid after signaling cleanup.
    }
  }

  private scheduleReconnect(): void {
    if (this.manualClose || this.disposed || !this.profile) return
    if (this.reconnectTimer !== null) return
    this.callbacks.onStatus("reconnecting")
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (!this.manualClose && !this.disposed && this.profile) {
        this.beginConnection("reconnecting")
      }
    }, 1_500)
  }

  private stopConnection(closePeer: boolean): void {
    this.connectAbort?.abort()
    this.connectAbort = null
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    if (this.disconnectTimer !== null) clearTimeout(this.disconnectTimer)
    this.disconnectTimer = null
    const session = this.signalSession
    this.signalSession = null
    if (session) {
      void waitFor(150).then(() => this.client.leaveRoom(session)).catch(() => {})
    }
    if (closePeer) {
      try {
        this.channel?.close()
        this.peerConnection?.close()
      } catch {
        // Closing an already-closed peer is safe to ignore.
      }
      this.channel = null
      this.peerConnection = null
    }
    this.accepted = false
  }

  private isCurrent(epoch: number): boolean {
    return !this.disposed && this.connectionEpoch === epoch
  }
}

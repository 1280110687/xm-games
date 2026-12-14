import fc from "fast-check"
import { describe, expect, it, vi } from "vitest"

import {
  ANIME_IMAGE_CACHE_BACKUP_KEY,
  ANIME_IMAGE_CACHE_KEY,
  ANIME_STORAGE_BACKUP_KEY,
  ANIME_STORAGE_KEY,
  readAnimeImageCache,
  readAnimeStorage,
  mergeAnimeEdit,
  browserAnimeStorage,
  writeAnimeStorage,
  type StorageLike,
} from "./storage"
import type { AnimeRecord } from "./types"

class MemoryStorage implements StorageLike {
  readonly values = new Map<string, string>()

  getItem(key: string): string | null {
    return this.values.get(key) ?? null
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value)
  }
}

const legacyRecord: AnimeRecord = {
  id: "legacy-id",
  title: "进击的巨人",
  totalEpisodes: 25,
  currentEpisode: 7,
  status: "watching",
  type: "anime",
  rating: 9,
  notes: "继续看",
  imageUrl: "https://example.com/cover.jpg",
  addedAt: 100,
  updatedAt: 200,
}

describe("anime tracker storage", () => {
  it("round-trips the released top-level array and all legacy fields", () => {
    const storage = new MemoryStorage()
    storage.setItem(ANIME_STORAGE_KEY, JSON.stringify([legacyRecord]))

    const loaded = readAnimeStorage(storage)

    expect(loaded.warning).toBeNull()
    expect(loaded.canPersist).toBe(true)
    expect(loaded.records).toEqual([legacyRecord])
    expect(writeAnimeStorage(storage, loaded.records)).toBe(true)
    expect(JSON.parse(storage.getItem(ANIME_STORAGE_KEY) ?? "null")).toEqual([
      legacyRecord,
    ])
  })

  it("backs up invalid JSON and prevents the empty fallback from overwriting it", () => {
    const storage = new MemoryStorage()
    const invalidValue = "[{broken-json]"
    storage.setItem(ANIME_STORAGE_KEY, invalidValue)

    const loaded = readAnimeStorage(storage)

    expect(loaded.records).toEqual([])
    expect(loaded.canPersist).toBe(false)
    expect(loaded.warning).toBe("invalid-json")
    expect(storage.getItem(ANIME_STORAGE_BACKUP_KEY)).toBe(invalidValue)
    expect(storage.getItem(ANIME_STORAGE_KEY)).toBe(invalidValue)
  })

  it("recovers records independently and backs up before normalized data can persist", () => {
    const storage = new MemoryStorage()
    const raw = JSON.stringify([
      {
        title: "旧记录",
        totalEpisodes: "12",
        currentEpisode: "3",
        status: "on-hold",
        type: "tv",
        rating: "8.5",
        updatedAt: "2020-01-02T00:00:00.000Z",
      },
      { id: "missing-title" },
      legacyRecord,
    ])
    storage.setItem(ANIME_STORAGE_KEY, raw)

    const loaded = readAnimeStorage(storage, 1_000)

    expect(loaded.warning).toBe("records-recovered")
    expect(loaded.canPersist).toBe(true)
    expect(loaded.recoveredCount).toBe(1)
    expect(loaded.skippedCount).toBe(1)
    expect(loaded.records).toHaveLength(2)
    expect(loaded.records[0]).toMatchObject({
      title: "旧记录",
      totalEpisodes: 12,
      currentEpisode: 3,
      status: "paused",
      type: "anime",
      rating: 8.5,
      notes: "",
      imageUrl: "",
    })
    expect(storage.getItem(ANIME_STORAGE_BACKUP_KEY)).toBe(raw)
  })

  it("refreshes a stale backup before a later recovery can overwrite current data", () => {
    const storage = new MemoryStorage()
    const currentRaw = JSON.stringify([
      { ...legacyRecord, currentEpisode: "8", status: "on-hold" },
    ])
    storage.setItem(ANIME_STORAGE_BACKUP_KEY, "older-backup")
    storage.setItem(ANIME_STORAGE_KEY, currentRaw)

    const loaded = readAnimeStorage(storage)

    expect(loaded.canPersist).toBe(true)
    expect(loaded.warning).toBe("records-recovered")
    expect(storage.getItem(ANIME_STORAGE_BACKUP_KEY)).toBe(currentRaw)
  })

  it("preserves unknown compatible fields when records hydrate and persist", () => {
    const storage = new MemoryStorage()
    const recordWithFutureField = {
      ...legacyRecord,
      sourceId: "bangumi:55770",
      customMetadata: { season: 1 },
    }
    storage.setItem(
      ANIME_STORAGE_KEY,
      JSON.stringify([recordWithFutureField]),
    )

    const loaded = readAnimeStorage(storage)

    expect(loaded.warning).toBeNull()
    expect(loaded.records[0]).toMatchObject({
      sourceId: "bangumi:55770",
      customMetadata: { season: 1 },
    })
    expect(writeAnimeStorage(storage, loaded.records)).toBe(true)
    expect(JSON.parse(storage.getItem(ANIME_STORAGE_KEY) ?? "[]")[0]).toMatchObject({
      sourceId: "bangumi:55770",
      customMetadata: { season: 1 },
    })
  })

  it("keeps usable legacy image URLs when one cache item is malformed", () => {
    const storage = new MemoryStorage()
    const raw = JSON.stringify({ valid: "https://example.com/a.jpg", bad: 3 })
    storage.setItem(ANIME_IMAGE_CACHE_KEY, raw)

    const loaded = readAnimeImageCache(storage)

    expect(loaded.cache).toEqual({ valid: "https://example.com/a.jpg" })
    expect(loaded.recoveredCount).toBe(1)
    expect(loaded.canPersist).toBe(true)
    expect(storage.getItem(ANIME_IMAGE_CACHE_BACKUP_KEY)).toBe(raw)
  })
})

describe("concurrent anime edits", () => {
  it("preserves progress, status and extensions updated while a note was being edited", () => {
    const latest = { ...legacyRecord, currentEpisode: 25, status: "completed" as const, updatedAt: 300, extension: 42 }
    expect(mergeAnimeEdit(legacyRecord, latest, { ...legacyRecord, notes: "edited", updatedAt: 400 }))
      .toEqual({ ...latest, notes: "edited", updatedAt: 400 })
  })
  it("detects deleted records and competing edits on the same field", () => {
    const edited = { ...legacyRecord, notes: "edited" }
    expect(mergeAnimeEdit(legacyRecord, undefined, edited)).toBeNull()
    expect(mergeAnimeEdit(legacyRecord, { ...legacyRecord, notes: "other" }, edited)).toBeNull()
    expect(mergeAnimeEdit(legacyRecord, edited, edited)).toEqual(edited)
  })
})

it("disables list and image writes if the localStorage getter itself is blocked", () => {
  vi.stubGlobal("window", { get localStorage() { throw new Error("denied") } })
  try {
    expect(readAnimeStorage(browserAnimeStorage)).toMatchObject({
      canPersist: false, warning: "storage-unavailable", records: [],
    })
    expect(readAnimeImageCache(browserAnimeStorage).canPersist).toBe(false)
    expect(writeAnimeStorage(browserAnimeStorage, [legacyRecord])).toBe(false)
    expect(() => browserAnimeStorage.getItem("probe")).toThrow("denied")
  } finally {
    vi.unstubAllGlobals()
  }
})

it("c79e797 preserves disjoint concurrent edits and rejects competing changes", () => {
  fc.assert(fc.property(fc.string(), fc.string(), fc.nat(25), fc.jsonValue(), (a, b, episode, extension) => {
    const latest = { ...legacyRecord, notes: a, extension, updatedAt: 500 }
    const edited = { ...legacyRecord, currentEpisode: episode, updatedAt: 300 }
    expect(mergeAnimeEdit(legacyRecord, latest, edited)).toEqual({ ...latest, currentEpisode: episode })
    if (a !== b && a !== legacyRecord.notes && b !== legacyRecord.notes)
      expect(mergeAnimeEdit(legacyRecord, latest, { ...edited, notes: b })).toBeNull()
  }))
})

it("4499539 never treats a blocked storage read as an empty writable library", () => {
  fc.assert(fc.property(fc.string(), message => {
    const blocked = { getItem() { throw new Error(message) }, setItem: vi.fn() }
    expect(readAnimeStorage(blocked).canPersist).toBe(false)
    expect(readAnimeImageCache(blocked).canPersist).toBe(false)
    expect(blocked.setItem).not.toHaveBeenCalled()
  }))
})

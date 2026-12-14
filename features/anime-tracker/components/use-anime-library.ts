"use client"

import { useEffect, useState } from "react"
import {
  browserAnimeStorage,
  isAnimeStorageEvent,
  readAnimeImageCache,
  readAnimeStorage,
  writeAnimeImageCache,
  writeAnimeStorage,
} from "@/features/anime-tracker/storage"
import type { AnimeRecord } from "@/features/anime-tracker/types"

export function useAnimeLibrary() {
  const [animeList, setAnimeList] = useState<AnimeRecord[]>([])
  const [imageCache, setImageCache] = useState<Record<string, string>>({})
  const [storageReady, setStorageReady] = useState(false)
  const [canPersistAnime, setCanPersistAnime] = useState(false)
  const [canPersistImages, setCanPersistImages] = useState(false)
  const [storageProtected, setStorageProtected] = useState(false)

  useEffect(() => {
    const animeStorage = readAnimeStorage(browserAnimeStorage)
    const legacyImageCache = readAnimeImageCache(browserAnimeStorage)
    setAnimeList(animeStorage.records)
    setImageCache(legacyImageCache.cache)
    setCanPersistAnime(animeStorage.canPersist)
    setCanPersistImages(legacyImageCache.canPersist)
    setStorageProtected(!animeStorage.canPersist)
    setStorageReady(true)
    const syncStorage = (event: StorageEvent) => {
      if (!isAnimeStorageEvent(event)) return
      const current = readAnimeStorage(browserAnimeStorage)
      setCanPersistAnime(current.canPersist)
      setStorageProtected(!current.canPersist)
      setAnimeList(current.records)
    }
    window.addEventListener("storage", syncStorage)
    return () => window.removeEventListener("storage", syncStorage)
  }, [])

  useEffect(() => {
    if (!storageReady || !canPersistAnime) return
    if (!writeAnimeStorage(browserAnimeStorage, animeList)) {
      setCanPersistAnime(false)
      setStorageProtected(true)
    }
  }, [animeList, canPersistAnime, storageReady])

  useEffect(() => {
    if (!storageReady || !canPersistImages) return
    if (!writeAnimeImageCache(browserAnimeStorage, imageCache)) {
      setCanPersistImages(false)
    }
  }, [canPersistImages, imageCache, storageReady])

  return { animeList, setAnimeList, setImageCache, storageReady, canPersistAnime, storageProtected }
}

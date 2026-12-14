"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { normalizeSearchQuery, searchAnimeOnline } from "@/features/anime-tracker/search"
import { readCachedAnimeSearch, writeCachedAnimeSearch } from "@/features/anime-tracker/search-cache"
import { browserAnimeStorage } from "@/features/anime-tracker/storage"
import type { AnimeMediaType, AnimeSearchResult } from "@/features/anime-tracker/types"

type SearchPhase =
  | "idle"
  | "loading"
  | "success"
  | "empty"
  | "offline"
  | "error"

function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState(true)

  useEffect(() => {
    setIsOnline(navigator.onLine)
    const handleOnline = () => setIsOnline(true)
    const handleOffline = () => setIsOnline(false)
    window.addEventListener("online", handleOnline)
    window.addEventListener("offline", handleOffline)
    return () => {
      window.removeEventListener("online", handleOnline)
      window.removeEventListener("offline", handleOffline)
    }
  }, [])

  return isOnline
}

export function useAnimeSearch(dialogOpen: boolean, mediaType: AnimeMediaType) {
  const isOnline = useOnlineStatus()
  const [searchQuery, setSearchQuery] = useState("")
  const [searchResults, setSearchResults] = useState<AnimeSearchResult[]>([])
  const [searchPhase, setSearchPhase] = useState<SearchPhase>("idle")
  const [showingCachedResults, setShowingCachedResults] = useState(false)
  const requestSequence = useRef(0)
  const searchController = useRef<AbortController | null>(null)
  const searchDebounceTimer = useRef<number | null>(null)
  const previousOnlineStatus = useRef(isOnline)

  const clearSearchState = useCallback(() => {
    if (searchDebounceTimer.current !== null) {
      window.clearTimeout(searchDebounceTimer.current)
      searchDebounceTimer.current = null
    }
    searchController.current?.abort()
    searchController.current = null
    requestSequence.current += 1
    setSearchResults([])
    setSearchPhase("idle")
    setShowingCachedResults(false)
  }, [])

  const runSearch = useCallback(async () => {
    const querySnapshot = searchQuery
    const mediaTypeSnapshot = mediaType
    const normalized = normalizeSearchQuery(querySnapshot)
    if (normalized.length < 2) {
      clearSearchState()
      return
    }

    searchController.current?.abort()
    const controller = new AbortController()
    searchController.current = controller
    const sequence = ++requestSequence.current

    let cachedResults: AnimeSearchResult[] = []
    setSearchResults([])
    setShowingCachedResults(false)
    try {
      const cached = readCachedAnimeSearch(
        browserAnimeStorage,
        querySnapshot,
        mediaTypeSnapshot,
      )
      if (cached) {
        cachedResults = cached.results
        setSearchResults(cached.results)
        setShowingCachedResults(true)
      }
    } catch {
      // Search remains usable without localStorage.
    }

    if (!isOnline) {
      setSearchPhase(cachedResults.length > 0 ? "success" : "offline")
      if (searchController.current === controller) searchController.current = null
      return
    }

    setSearchPhase("loading")
    try {
      const results = await searchAnimeOnline(querySnapshot, mediaTypeSnapshot, {
        signal: controller.signal,
      })
      if (sequence !== requestSequence.current) return

      setSearchResults(results)
      setShowingCachedResults(false)
      setSearchPhase(results.length > 0 ? "success" : "empty")
      if (results.length > 0) {
        try {
          writeCachedAnimeSearch(browserAnimeStorage, {
            query: querySnapshot,
            mediaType: mediaTypeSnapshot,
            cachedAt: Date.now(),
            results,
          })
        } catch {
          // The live result remains available even when the cache is blocked.
        }
      }
    } catch {
      if (controller.signal.aborted || sequence !== requestSequence.current) return
      setSearchPhase(cachedResults.length > 0 ? "success" : "error")
      setShowingCachedResults(cachedResults.length > 0)
    } finally {
      if (searchController.current === controller) searchController.current = null
    }
  }, [clearSearchState, mediaType, isOnline, searchQuery])

  const updateSearchQuery = (value: string) => {
    clearSearchState()
    setSearchQuery(value)
  }

  const runSearchImmediately = () => {
    if (searchDebounceTimer.current !== null) {
      window.clearTimeout(searchDebounceTimer.current)
      searchDebounceTimer.current = null
    }
    void runSearch()
  }

  useEffect(() => {
    if (!dialogOpen) return
    if (normalizeSearchQuery(searchQuery).length < 2) {
      clearSearchState()
      return
    }

    const timer = window.setTimeout(() => {
      if (searchDebounceTimer.current === timer) {
        searchDebounceTimer.current = null
      }
      void runSearch()
    }, 450)
    searchDebounceTimer.current = timer
    return () => {
      window.clearTimeout(timer)
      if (searchDebounceTimer.current === timer) {
        searchDebounceTimer.current = null
      }
    }
  }, [clearSearchState, dialogOpen, runSearch, searchQuery])

  useEffect(() => {
    if (previousOnlineStatus.current === isOnline) return
    previousOnlineStatus.current = isOnline
    if (!dialogOpen || normalizeSearchQuery(searchQuery).length < 2) return

    clearSearchState()
    void runSearch()
  }, [clearSearchState, dialogOpen, isOnline, runSearch, searchQuery])

  useEffect(
    () => () => {
      searchController.current?.abort()
      if (searchDebounceTimer.current !== null) {
        window.clearTimeout(searchDebounceTimer.current)
      }
    },
    [],
  )

  return {
    isOnline,
    searchQuery,
    setSearchQuery,
    searchResults,
    searchPhase,
    showingCachedResults,
    clearSearchState,
    updateSearchQuery,
    runSearchImmediately,
  }
}

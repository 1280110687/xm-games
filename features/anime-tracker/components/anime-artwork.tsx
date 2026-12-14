"use client"

import { useEffect, useState } from "react"
import { Check, Film, ImageIcon, Star, Tv } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { cacheCoverImage, readCachedCoverBlob } from "@/features/anime-tracker/cover-cache"
import { getBestMatchedTitle } from "@/features/anime-tracker/search"
import type { AnimeMediaType, AnimeSearchResult } from "@/features/anime-tracker/types"
import type { TranslationKey } from "@/lib/i18n"
import { cn } from "@/lib/utils"

export function mediaIcon(type: AnimeMediaType, className = "h-4 w-4") {
  const Icon = type === "anime" ? Tv : Film
  return <Icon className={className} aria-hidden="true" />
}

function useCoverSource(sourceUrl: string, shouldPersist: boolean): string {
  const [cachedUrl, setCachedUrl] = useState("")

  useEffect(() => {
    let isCurrent = true
    let objectUrl = ""
    const controller = new AbortController()

    setCachedUrl("")
    if (!sourceUrl) return () => controller.abort()

    const applyCachedBlob = async () => {
      const cachedBlob = await readCachedCoverBlob(sourceUrl)
      if (cachedBlob && isCurrent) {
        objectUrl = URL.createObjectURL(cachedBlob)
        setCachedUrl(objectUrl)
        return true
      }
      return false
    }

    void (async () => {
      const found = await applyCachedBlob()
      if (!found && shouldPersist && navigator.onLine) {
        const cached = await cacheCoverImage(sourceUrl, undefined, controller.signal)
        if (cached && isCurrent) await applyCachedBlob()
      }
    })()

    return () => {
      isCurrent = false
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [shouldPersist, sourceUrl])

  return cachedUrl || sourceUrl
}

/* eslint-disable @next/next/no-img-element -- Arbitrary legacy URLs and cached Blob URLs cannot use a fixed Next Image allow-list. */
export function AnimeCover({
  sourceUrl,
  title,
  type = "anime",
  className,
  persist = true,
}: {
  sourceUrl: string
  title: string
  type?: AnimeMediaType
  className?: string
  persist?: boolean
}) {
  const resolvedUrl = useCoverSource(sourceUrl, persist)
  const [failed, setFailed] = useState(false)

  useEffect(() => setFailed(false), [resolvedUrl])

  if (!resolvedUrl || failed) {
    return (
      <div
        className={cn(
          "flex items-center justify-center bg-gradient-to-br from-primary/10 via-muted to-accent/20 text-muted-foreground",
          className,
        )}
        role="img"
        aria-label={title}
      >
        {mediaIcon(type, "h-8 w-8")}
      </div>
    )
  }

  return (
    <img
      src={resolvedUrl}
      alt={title}
      className={cn("object-cover", className)}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  )
}
/* eslint-enable @next/next/no-img-element */

export function SearchResultItem({
  result,
  query,
  selectedCover,
  onUseTitle,
  onUseCover,
  t,
}: {
  result: AnimeSearchResult
  query: string
  selectedCover: string
  onUseTitle: () => void
  onUseCover: () => void
  t: (key: TranslationKey) => string
}) {
  const matchedTitle = getBestMatchedTitle(query, result)
  const coverSelected = Boolean(result.imageUrl) && result.imageUrl === selectedCover

  return (
    <article
      className="surface-card grid grid-cols-[72px_minmax(0,1fr)] gap-3 rounded-2xl border border-border/70 bg-card/70 p-2.5 shadow-sm"
      role="listitem"
    >
      <AnimeCover
        sourceUrl={result.imageUrl}
        title={result.title}
        className="h-24 w-[72px] rounded-xl"
        persist={false}
      />
      <div className="min-w-0">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h4 className="line-clamp-1 text-sm font-semibold">{result.title}</h4>
            {result.originalTitle && result.originalTitle !== result.title && (
              <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                {result.originalTitle}
              </p>
            )}
          </div>
          <Badge variant="outline" className="shrink-0 text-[10px] uppercase">
            {result.source}
          </Badge>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          {result.year && <span>{result.year}</span>}
          {result.mediaType && <span>{result.mediaType}</span>}
          {result.totalEpisodes && (
            <span>
              {result.totalEpisodes} {t("episodesUnit")}
            </span>
          )}
          {result.externalScore !== null && (
            <span className="inline-flex items-center gap-1">
              <Star className="h-3 w-3 fill-amber-400 text-amber-400" aria-hidden="true" />
              {result.externalScore}
            </span>
          )}
        </div>

        <p className="mt-1 truncate text-[11px] text-muted-foreground">
          {matchedTitle}
        </p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onUseTitle}
            aria-label={`${t("animeUseTitle")}: ${matchedTitle}`}
          >
            {t("animeUseTitle")}
          </Button>
          <Button
            type="button"
            variant={coverSelected ? "secondary" : "default"}
            size="sm"
            disabled={!result.imageUrl}
            onClick={onUseCover}
            aria-label={`${
              coverSelected ? t("animeCoverSelected") : t("animeUseCover")
            }: ${result.title}`}
          >
            {coverSelected ? <Check aria-hidden="true" /> : <ImageIcon aria-hidden="true" />}
            {coverSelected ? t("animeCoverSelected") : t("animeUseCover")}
          </Button>
        </div>
      </div>
    </article>
  )
}

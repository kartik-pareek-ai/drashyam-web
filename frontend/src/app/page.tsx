"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Popcorn } from "lucide-react";
import { homepage } from "@/lib/api";
import { getHistory } from "@/lib/history";
import { getFavorites } from "@/lib/favorites";
import type { CatalogItem, FavoriteItem, WatchHistoryItem } from "@/lib/types";
import { Hero } from "@/components/Hero";
import { Shelf } from "@/components/Shelf";
import { MovieCard, MovieCardSkeleton } from "@/components/MovieCard";

function historyToCatalog(item: WatchHistoryItem): CatalogItem {
  return {
    id: { provider: (item.provider as CatalogItem["id"]["provider"]) ?? "moviebox", value: item.subject_id },
    title:
      item.episode > 0 && item.stype === 2
        ? `${item.title} · S${item.season}E${item.episode}`
        : item.title,
    media_type: item.stype === 2 ? "series" : "movie",
    year: item.release_year || null,
    poster_url: item.cover_url,
    season_count: null,
  };
}

function favoriteToCatalog(item: FavoriteItem): CatalogItem {
  return {
    id: { provider: (item.provider as CatalogItem["id"]["provider"]) ?? "moviebox", value: item.subject_id },
    title: item.title,
    media_type: item.stype === 2 ? "series" : "movie",
    year: item.release_year || null,
    poster_url: item.cover_url,
    season_count: null,
  };
}

// deterministic PRNG so the homepage order changes once per day, not per reload
function dailySeed(): number {
  const d = new Date();
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function dailyShuffle<T>(items: T[]): T[] {
  const rand = mulberry32(dailySeed());
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export default function HomePage() {
  const [discover, setDiscover] = useState<CatalogItem[]>([]);
  const [continueWatching, setContinueWatching] = useState<CatalogItem[]>([]);
  const [favs, setFavs] = useState<CatalogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setContinueWatching(
      getHistory()
        .filter((h) => !h.completed && h.progress_seconds > 0)
        .slice(0, 12)
        .map(historyToCatalog),
    );
    setFavs(getFavorites().slice(0, 12).map(favoriteToCatalog));
    homepage("2", 1)
      .then((res) => {
        if (cancelled) return;
        setDiscover(dailyShuffle(res.items).slice(0, 50));
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setError("Could not load the catalog.");
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const featured = discover[0];

  return (
    <div className="pb-16">
      {featured && !loading ? (
        <Hero item={featured} />
      ) : (
        <div className="relative overflow-hidden">
          <div className="mx-auto flex min-h-[300px] max-w-[1400px] items-center px-4 pt-24 sm:px-6">
            <div className="max-w-xl">
              <h1 className="text-balance text-4xl font-bold leading-[1.05] tracking-tight sm:text-5xl">
                Stream movies &amp; shows
              </h1>
              <p className="mt-4 max-w-lg text-[15px] leading-relaxed text-mist/90">
                Search the catalog, pick a quality and audio track, and start
                watching — all through the DRISHYAM backend.
              </p>
            </div>
          </div>
        </div>
      )}

      <div className="mx-auto max-w-[1400px] px-4 sm:px-6">
        {error && (
          <div className="mt-10 rounded-xl border border-amber-500/20 bg-amber-500/10 px-4 py-3 text-[14px] text-amber-200">
            {error} <button className="underline" onClick={() => window.location.reload()}>Retry</button>
          </div>
        )}

        <section className="mt-10 first:mt-0">
          <div className="mb-4 flex items-baseline gap-3">
            <h2 className="text-[17px] font-bold tracking-tight text-white">
              Trending Now
            </h2>
            <Link
              href="/search"
              className="text-[12px] font-medium text-white/50 transition-colors hover:text-white"
            >
              Explore All &gt;
            </Link>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {loading
              ? Array.from({ length: 12 }).map((_, i) => (
                  <MovieCardSkeleton key={i} />
                ))
              : discover
                  .slice(featured ? 1 : 0)
                  .map((item, i) => (
                    <MovieCard
                      key={`${item.id.provider}:${item.id.value}-${i}`}
                      item={item}
                    />
                  ))}
          </div>
        </section>

        {continueWatching.length > 0 && (
          <Shelf
            title="Continue Watching"
            items={continueWatching}
            href="/history"
          />
        )}

        {favs.length > 0 && (
          <Shelf title="My List" items={favs} href="/favorites" />
        )}

        {!loading && discover.length === 0 && !error && (
          <div className="mt-16 flex flex-col items-center gap-4 text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-panel text-fog">
              <Popcorn size={24} />
            </span>
            <div>
              <h2 className="text-lg font-semibold">Nothing here yet</h2>
              <p className="mt-1 text-[14px] text-fog">
                Search for a title to get started.
              </p>
            </div>
            <Link href="/search" className="btn btn-primary">
              Search <ArrowRight size={15} />
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}

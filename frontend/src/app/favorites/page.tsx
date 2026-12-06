"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Heart, X } from "lucide-react";
import { favorites, removeFavorite } from "@/lib/api";
import type { FavoriteItem } from "@/lib/types";
import { MovieCardSkeleton } from "@/components/MovieCard";
import { MovieCard } from "@/components/MovieCard";
import type { CatalogItem } from "@/lib/types";

function toCatalog(item: FavoriteItem): CatalogItem {
  return {
    id: {
      provider: (item.provider as CatalogItem["id"]["provider"]) ?? "moviebox",
      value: item.subject_id,
    },
    title: item.title,
    media_type: item.stype === 2 ? "series" : "movie",
    year: item.release_year || null,
    poster_url: item.cover_url,
    season_count: null,
  };
}

export default function FavoritesPage() {
  const [items, setItems] = useState<FavoriteItem[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(() => {
    favorites()
      .then(setItems)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  async function remove(item: FavoriteItem) {
    await removeFavorite({
      provider: item.provider,
      subject_id: item.subject_id,
      title: item.title,
      stype: item.stype,
      release_year: item.release_year,
    }).catch(() => {});
    refresh();
  }

  return (
    <div className="mx-auto max-w-[1400px] px-4 pb-8 pt-36 sm:px-6">
      <h1 className="text-2xl font-bold tracking-tight">Favorites</h1>
      <p className="mt-1 text-[14px] text-fog">Saved titles, newest first.</p>

      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
        {loading &&
          Array.from({ length: 6 }).map((_, i) => <MovieCardSkeleton key={i} />)}

        {!loading && items.length === 0 && (
          <div className="col-span-full mt-14 flex flex-col items-center gap-3 text-center">
            <Heart size={28} className="text-fog" />
            <p className="text-[15px] text-fog">
              No favorites yet — tap Save on any title.
            </p>
            <Link href="/search" className="btn btn-primary mt-1">
              Find something
            </Link>
          </div>
        )}

        {items.map((item) => (
          <div key={`${item.provider}:${item.subject_id}`} className="group relative">
            <MovieCard item={toCatalog(item)} />
            <button
              type="button"
              onClick={() => remove(item)}
              className="icon-btn absolute right-2 top-2 z-10 !h-8 !w-8 bg-black/60 opacity-0 backdrop-blur-sm transition-opacity group-hover:opacity-100 focus:opacity-100"
              aria-label={`Remove ${item.title} from favorites`}
            >
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

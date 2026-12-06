"use client";

import type { CatalogItem } from "@/lib/types";
import { MovieCard, MovieCardSkeleton } from "./MovieCard";

export function Shelf({
  title,
  items,
  loading,
}: {
  title: string;
  items: CatalogItem[];
  loading?: boolean;
}) {
  if (!loading && items.length === 0) return null;
  return (
    <section className="mt-8 first:mt-0">
      <h2 className="mb-3 text-[15px] font-semibold tracking-tight text-paper">
        {title}
      </h2>
      <div className="shelf-row -mx-1 px-1">
        {loading
          ? Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="shelf-item">
                <MovieCardSkeleton />
              </div>
            ))
          : items.map((item, i) => (
              <div
                key={`${item.id.provider}:${item.id.value}-${i}`}
                className="shelf-item"
              >
                <MovieCard item={item} />
              </div>
            ))}
      </div>
    </section>
  );
}

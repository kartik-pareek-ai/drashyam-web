"use client";

import Link from "next/link";
import { useState } from "react";
import { Film, Tv } from "lucide-react";
import type { CatalogItem } from "@/lib/types";
import { posterUrl } from "@/lib/api";

export function MovieCard({ item }: { item: CatalogItem }) {
  const [imgOk, setImgOk] = useState(true);
  const src = posterUrl(item.poster_url);
  const href = `/details/${encodeURIComponent(item.id.value)}?provider=${item.id.provider}`;

  return (
    <Link href={href} className="card-link block" aria-label={item.title}>
      <div className="relative">
        {src && imgOk ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt={item.title}
            className="card-poster"
            loading="lazy"
            onError={() => setImgOk(false)}
          />
        ) : (
          <div className="card-poster flex items-center justify-center bg-panel-2 text-fog">
            {item.media_type === "series" ? <Tv size={28} /> : <Film size={28} />}
          </div>
        )}
        <div className="absolute top-2 left-2 flex gap-1.5">
          <span className="rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white/90 backdrop-blur-sm">
            {item.media_type === "series" ? "Series" : "Movie"}
          </span>
        </div>
        {item.year && (
          <span className="absolute bottom-2 right-2 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white/90 backdrop-blur-sm">
            {item.year}
          </span>
        )}
      </div>
      <div className="px-2.5 py-2">
        <p className="truncate text-[13px] font-medium text-paper">{item.title}</p>
      </div>
    </Link>
  );
}

export function MovieCardSkeleton() {
  return (
    <div>
      <div className="skeleton aspect-[2/3] w-full rounded-xl" />
      <div className="skeleton mt-2 h-3.5 w-3/4 rounded" />
    </div>
  );
}

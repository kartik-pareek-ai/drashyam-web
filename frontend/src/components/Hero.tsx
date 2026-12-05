"use client";

import Link from "next/link";
import { useState } from "react";
import { Film, Info, Play, Tv } from "lucide-react";
import type { CatalogItem } from "@/lib/types";
import { posterUrl } from "@/lib/api";

export function Hero({ item }: { item: CatalogItem }) {
  const [imgOk, setImgOk] = useState(true);
  const src = posterUrl(item.poster_url);
  const href = `/details/${encodeURIComponent(item.id.value)}?provider=${item.id.provider}`;

  return (
    <section className="relative -mt-14 overflow-hidden sm:-mt-16">
      {/* ambient blurred poster backdrop */}
      {src && imgOk && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt=""
          aria-hidden
          className="absolute inset-0 h-full w-full scale-125 object-cover opacity-25 blur-3xl"
        />
      )}
      <div className="hero-scrim absolute inset-0" />

      <div className="relative mx-auto flex min-h-[540px] max-w-[1400px] items-end gap-10 px-4 pb-14 pt-32 sm:px-6 md:items-center md:pb-0 md:pt-36">
        <div className="max-w-xl">
          <div className="rise-in flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.14em] text-flame">
            {item.media_type === "series" ? <Tv size={14} /> : <Film size={14} />}
            {item.media_type === "series" ? "Series" : "Movie"}
            {item.year ? <span className="text-fog">· {item.year}</span> : null}
          </div>
          <h1 className="rise-in rise-in-1 mt-3 text-balance text-4xl font-bold leading-[1.05] tracking-tight sm:text-5xl">
            {item.title}
          </h1>
          <p className="rise-in rise-in-2 mt-4 max-w-lg text-[15px] leading-relaxed text-mist/90">
            {item.media_type === "series"
              ? "Browse seasons and episodes, pick a quality and start streaming."
              : "Pick a quality and audio track, then start streaming instantly."}
          </p>
          <div className="rise-in rise-in-3 mt-7 flex flex-wrap items-center gap-3">
            <Link href={href} className="btn btn-primary !px-6 !py-3 !text-[15px]">
              <Play size={16} fill="currentColor" />
              View details
            </Link>
            <Link href={href} className="btn btn-ghost !px-6 !py-3 !text-[15px]">
              <Info size={16} />
              More info
            </Link>
          </div>
        </div>

        {/* poster card */}
        <div className="rise-in rise-in-2 relative hidden shrink-0 md:block">
          <div className="w-56 overflow-hidden rounded-2xl border border-white/10 shadow-2xl shadow-black/60 lg:w-64">
            {src && imgOk ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={src}
                alt={item.title}
                className="aspect-[2/3] w-full object-cover"
                onError={() => setImgOk(false)}
              />
            ) : (
              <div className="flex aspect-[2/3] w-full items-center justify-center bg-panel-2 text-fog">
                {item.media_type === "series" ? <Tv size={40} /> : <Film size={40} />}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

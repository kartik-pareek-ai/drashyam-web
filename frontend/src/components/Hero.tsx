"use client";

import Link from "next/link";
import { useState } from "react";
import { Info, Play } from "lucide-react";
import type { CatalogItem } from "@/lib/types";
import { posterUrl } from "@/lib/api";

export function Hero({ item }: { item: CatalogItem }) {
  const [imgOk, setImgOk] = useState(true);
  const src = posterUrl(item.poster_url);
  const href = `/details/${encodeURIComponent(item.id.value)}?provider=${item.id.provider}`;
  const isSeries = item.media_type === "series";

  return (
    <section className="relative h-[82vh] min-h-[560px] w-full overflow-hidden">
      {/* full-bleed backdrop */}
      {src && imgOk && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt=""
          aria-hidden
          className="absolute inset-0 h-full w-full scale-105 object-cover"
          onError={() => setImgOk(false)}
        />
      )}
      {!src || !imgOk ? (
        <div className="absolute inset-0 bg-[radial-gradient(120%_90%_at_20%_10%,#1c1c22_0%,#0a0a0c_60%)]" />
      ) : null}
      <div className="hero-scrim absolute inset-0" />

      <div className="relative mx-auto flex h-full max-w-[1600px] items-end px-4 pb-20 pt-44 sm:px-6 md:items-center md:pb-0">
        <div className="max-w-2xl">
          <p className="rise-in flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.22em] text-white/70">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-accent" />
            {isSeries ? "TV Show" : "Movie"}
            {item.year ? <span>• {item.year}</span> : null}
            <span>• HD</span>
          </p>
          <h1 className="rise-in rise-in-1 font-display mt-4 text-[clamp(3rem,9vw,6.5rem)] uppercase leading-[0.95] tracking-wide text-white">
            {item.title}
          </h1>
          <p className="rise-in rise-in-2 mt-5 max-w-xl text-[15px] leading-relaxed text-white/75">
            {isSeries
              ? "Browse seasons and episodes, pick a quality and start streaming."
              : "Pick a quality and audio track, then start streaming instantly."}
          </p>
          <div className="rise-in rise-in-3 mt-8 flex flex-wrap items-center gap-3">
            <Link
              href={href}
              className="btn !border-0 !bg-white !px-7 !py-3 !text-[15px] !text-[#0a0a0c] hover:!bg-white/90"
            >
              <Play size={16} fill="currentColor" />
              Play
            </Link>
            <Link
              href={href}
              className="btn !border-white/20 !bg-white/15 !px-7 !py-3 !text-[15px] backdrop-blur-md hover:!bg-white/25"
            >
              <Info size={16} />
              More info
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

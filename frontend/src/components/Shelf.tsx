"use client";

import Link from "next/link";
import { useRef } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { CatalogItem } from "@/lib/types";
import { MovieCard, MovieCardSkeleton } from "./MovieCard";

export function Shelf({
  title,
  items,
  loading,
  href,
}: {
  title: string;
  items: CatalogItem[];
  loading?: boolean;
  href?: string;
}) {
  const rowRef = useRef<HTMLDivElement>(null);

  function scrollBy(dir: 1 | -1) {
    const el = rowRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: "smooth" });
  }

  if (!loading && items.length === 0) return null;
  return (
    <section className="group/shelf relative mt-10 first:mt-0">
      <div className="mb-3 flex items-baseline gap-3">
        <h2 className="text-[17px] font-bold tracking-tight text-white">
          {title}
        </h2>
        {href && (
          <Link
            href={href}
            className="text-[12px] font-medium text-white/50 transition-colors hover:text-white"
          >
            Explore All &gt;
          </Link>
        )}
      </div>
      <div className="relative">
        <button
          type="button"
          className="shelf-arrow left-0"
          data-dir="left"
          onClick={() => scrollBy(-1)}
          aria-label={`Scroll ${title} left`}
        >
          <ChevronLeft size={26} />
        </button>
        <div ref={rowRef} className="shelf-row no-scrollbar -mx-1 px-1">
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
        <button
          type="button"
          className="shelf-arrow right-0"
          data-dir="right"
          onClick={() => scrollBy(1)}
          aria-label={`Scroll ${title} right`}
        >
          <ChevronRight size={26} />
        </button>
      </div>
    </section>
  );
}

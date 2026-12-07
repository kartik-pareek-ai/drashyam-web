"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Film, Play, Plus, ThumbsDown, ThumbsUp, Tv } from "lucide-react";
import type { CatalogItem } from "@/lib/types";
import { posterUrl } from "@/lib/api";
import { isFavorite, toggleFavoriteLocal } from "@/lib/favorites";
import { getFeedback, toggleFeedback, type Feedback } from "@/lib/feedback";

const HOVER_DELAY = 500;
const POP_W = 336;
const POP_H = 420;

export function MovieCard({ item }: { item: CatalogItem }) {
  const [imgOk, setImgOk] = useState(true);
  const [preview, setPreview] = useState<{ top: number; left: number } | null>(null);
  const [favorited, setFavorited] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const src = posterUrl(item.poster_url);
  const href = `/details/${encodeURIComponent(item.id.value)}?provider=${item.id.provider}`;
  const { provider, value: subjectId } = item.id;

  useEffect(() => {
    setFavorited(isFavorite(provider, subjectId));
    setFeedback(getFeedback(provider, subjectId));
  }, [provider, subjectId]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  // fixed-position popup detaches from the card on scroll — close it
  useEffect(() => {
    if (!preview) return;
    const close = () => setPreview(null);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [preview]);

  function openPreview() {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.min(Math.max(rect.left + rect.width / 2 - POP_W / 2, 8), vw - POP_W - 8);
    const below = rect.bottom + 8 + POP_H <= vh || rect.top - POP_H - 8 < 8;
    const top = below
      ? Math.min(rect.bottom + 8, vh - POP_H - 8)
      : rect.top - POP_H - 8;
    setPreview({ top: Math.max(8, top), left });
  }

  function onEnter() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(openPreview, HOVER_DELAY);
  }

  function onLeave() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setPreview(null);
  }

  function onToggleFav(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    const nowFav = toggleFavoriteLocal({
      provider,
      subject_id: subjectId,
      title: item.title,
      cover_url: item.poster_url,
      stype: item.media_type === "series" ? 2 : 1,
      release_year: item.year ?? "",
    });
    setFavorited(nowFav);
  }

  function onFeedback(kind: Feedback) {
    setFeedback(toggleFeedback(provider, subjectId, kind));
  }

  return (
    <div
      ref={wrapRef}
      className="relative"
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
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
          <span className="absolute left-2 top-2 rounded bg-accent px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
            DR
          </span>
          {item.year && (
            <span className="absolute bottom-2 right-2 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-medium text-white/90 backdrop-blur-sm">
              {item.year}
            </span>
          )}
        </div>
        <div className="px-2.5 py-2">
          <p className="truncate text-[13px] font-medium text-paper">{item.title}</p>
        </div>
      </Link>

      {preview && (
        <div
          className="preview-pop"
          style={{ top: preview.top, left: preview.left }}
          role="dialog"
          aria-label={`Preview: ${item.title}`}
        >
          <div className="relative">
            {src && imgOk ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={src} alt="" className="preview-art" />
            ) : (
              <div className="preview-art flex items-center justify-center bg-panel-2 text-fog">
                {item.media_type === "series" ? <Tv size={30} /> : <Film size={30} />}
              </div>
            )}
            <div className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-[#141418] to-transparent" />
            <p className="absolute bottom-2 left-3 right-3 truncate text-[15px] font-bold text-white">
              {item.title}
            </p>
          </div>

          <div className="preview-actions flex items-center gap-2 px-3 pt-3">
            <Link
              href={href}
              className="pbtn"
              data-kind="play"
              aria-label={`Play ${item.title}`}
              onClick={onLeave}
            >
              <Play size={15} fill="currentColor" />
            </Link>
            <button
              type="button"
              className="pbtn"
              data-active={favorited}
              aria-label={favorited ? "Remove from My List" : "Add to My List"}
              aria-pressed={favorited}
              onClick={onToggleFav}
            >
              {favorited ? <Check size={15} /> : <Plus size={15} />}
            </button>
            <button
              type="button"
              className="pbtn"
              data-active={feedback === "like"}
              aria-label="Like"
              aria-pressed={feedback === "like"}
              onClick={() => onFeedback("like")}
            >
              <ThumbsUp size={14} fill={feedback === "like" ? "currentColor" : "none"} />
            </button>
            <button
              type="button"
              className="pbtn"
              data-active={feedback === "dislike"}
              aria-label="Dislike"
              aria-pressed={feedback === "dislike"}
              onClick={() => onFeedback("dislike")}
            >
              <ThumbsDown size={14} fill={feedback === "dislike" ? "currentColor" : "none"} />
            </button>
            <span className="flex-1" />
            <Link
              href={href}
              className="pbtn"
              aria-label="More details"
              onClick={onLeave}
            >
              <ChevronDown size={15} />
            </Link>
          </div>

          <div className="px-3 pb-3 pt-2.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px]">
              {item.year && <span className="font-medium text-white/85">{item.year}</span>}
              {item.year && <span className="text-white/50">•</span>}
              <span className="text-white/60">
                {item.media_type === "series" ? "TV Show" : "Movie"}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function MovieCardSkeleton() {
  return (
    <div>
      <div className="skeleton aspect-[2/3] w-full rounded-lg" />
      <div className="skeleton mt-2 h-3.5 w-3/4 rounded" />
    </div>
  );
}

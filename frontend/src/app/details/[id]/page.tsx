"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { ArrowLeft, Heart, Star, Tv } from "lucide-react";
import { details as fetchDetails, posterUrl } from "@/lib/api";
import { isFavorite, toggleFavoriteLocal } from "@/lib/favorites";
import type { MediaDetails, ProviderKind } from "@/lib/types";
import { StreamPicker } from "@/components/StreamPicker";

const VALID_PROVIDERS = new Set([
  "moviebox",
  "fourkhdhub",
  "bdix_circleftp",
  "bdix_dhakaflix",
  "addons",
  "dramachi",
]);

function DetailsInner() {
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const id = decodeURIComponent(params.id ?? "");
  const providerParam = searchParams.get("provider") ?? "moviebox";
  const provider = (VALID_PROVIDERS.has(providerParam)
    ? providerParam
    : "moviebox") as ProviderKind;

  const [data, setData] = useState<MediaDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [season, setSeason] = useState(0);
  const [episode, setEpisode] = useState(0);
  const [dubIndex, setDubIndex] = useState(0); // 0 = original subject
  const [favorited, setFavorited] = useState(false);
  const [favBusy, setFavBusy] = useState(false);

  const requestedSeason = Number(searchParams.get("season"));
  const requestedEpisode = Number(searchParams.get("episode"));
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchDetails(id, provider)
      .then((d) => {
        if (cancelled) return;
        setData(d);
        setFavorited(isFavorite(d.id.provider, d.id.value));
        const current = d.seasons.find(s => s.number === requestedSeason) ?? d.seasons[0];
        setSeason(current?.number ?? 0);
        setEpisode((current?.episodes.find(e => e.number === requestedEpisode) ?? current?.episodes[0])?.number ?? 0);
      })
      .catch((e) => {
        if (!cancelled) setError(e?.message ?? "Failed to load details");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id, provider, requestedSeason, requestedEpisode]);

  // subject id switches when a dub/language is picked
  const subjectId = useMemo(() => {
    if (!data) return id;
    if (dubIndex > 0 && data.dubs[dubIndex - 1]) {
      return data.dubs[dubIndex - 1].subject_id || data.id.value;
    }
    return data.id.value;
  }, [data, id, dubIndex]);

  const isSeries = !!data && (data.media_type === "series" || data.seasons.length > 0);

  function onToggleFavorite() {
    if (!data || favBusy) return;
    setFavBusy(true);
    setFavorited(
      toggleFavoriteLocal({
        provider: data.id.provider,
        subject_id: data.id.value,
        title: data.title,
        cover_url: data.poster_url,
        stype: data.media_type === "series" || data.seasons.length > 0 ? 2 : 1,
        release_year: data.year ?? "",
      }),
    );
    setFavBusy(false);
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-[1400px] px-4 pb-8 pt-36 sm:px-6">
        <div className="skeleton h-6 w-32 rounded" />
        <div className="mt-6 flex gap-6">
          <div className="skeleton hidden aspect-[2/3] w-56 rounded-xl md:block" />
          <div className="flex-1 space-y-3">
            <div className="skeleton h-9 w-2/3 rounded" />
            <div className="skeleton h-4 w-1/3 rounded" />
            <div className="skeleton h-20 w-full rounded" />
          </div>
        </div>
        <div className="skeleton mt-8 h-64 w-full rounded-2xl" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="mx-auto max-w-[1400px] px-4 pb-16 pt-36 text-center sm:px-6">
        <p className="text-[15px] text-fog">{error ?? "Title not found."}</p>
        <button className="btn btn-ghost" onClick={() => window.location.reload()}>Retry</button>
        <Link href="/search" className="btn btn-ghost mt-4">
          Back to search
        </Link>
      </div>
    );
  }

  const poster = posterUrl(data.poster_url);
  const meta = [
    data.year,
    data.imdb_rating ? `IMDb ${data.imdb_rating}` : null,
    data.duration,
    ...data.genres.slice(0, 3),
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="pb-16">
      <div className="mx-auto max-w-[1400px] px-4 pb-16 pt-36 sm:px-6">
        <Link
          href="/search"
          className="inline-flex items-center gap-1.5 text-[13px] font-medium text-fog transition-colors hover:text-paper"
        >
          <ArrowLeft size={14} /> Back
        </Link>

        <div className="mt-5 flex flex-col gap-6 md:flex-row md:gap-8">
          {/* poster */}
          <div className="mx-auto w-44 shrink-0 sm:w-52 md:mx-0 md:w-64">
            <div className="overflow-hidden rounded-2xl border border-line shadow-2xl shadow-black/50">
              {poster ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={poster} alt={data.title} className="aspect-[2/3] w-full object-cover" />
              ) : (
                <div className="flex aspect-[2/3] w-full items-center justify-center bg-panel-2 text-fog">
                  {isSeries ? <Tv size={40} /> : <Star size={40} />}
                </div>
              )}
            </div>
          </div>

          {/* info */}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h1 className="text-balance text-3xl font-bold tracking-tight sm:text-4xl">
                  {data.title}
                </h1>
                {data.tagline && (
                  <p className="mt-1 text-[14px] italic text-fog">{data.tagline}</p>
                )}
                {meta && <p className="mt-2 text-[13px] text-mist">{meta}</p>}
              </div>
              <button
                type="button"
                className={`btn ${favorited ? "btn-primary" : "btn-ghost"}`}
                onClick={onToggleFavorite}
                disabled={favBusy}
                aria-pressed={favorited}
              >
                <Heart size={15} fill={favorited ? "currentColor" : "none"} />
                {favorited ? "Saved" : "Save"}
              </button>
            </div>

            {data.description && (
              <p className="mt-4 max-w-3xl text-[14px] leading-relaxed text-mist">
                {data.description}
              </p>
            )}

            <dl className="mt-5 grid max-w-3xl grid-cols-1 gap-x-8 gap-y-2 text-[13px] sm:grid-cols-2">
              {data.director && (
                <div className="flex gap-2">
                  <dt className="w-20 shrink-0 text-fog">Director</dt>
                  <dd className="text-mist">{data.director}</dd>
                </div>
              )}
              {data.stars && (
                <div className="flex gap-2">
                  <dt className="w-20 shrink-0 text-fog">Cast</dt>
                  <dd className="text-mist">{data.stars}</dd>
                </div>
              )}
            </dl>

            {/* language / dub selector */}
            {data.dubs.length > 1 && (
              <div className="mt-6">
                <label className="mb-1.5 block text-[12px] font-medium uppercase tracking-wide text-fog">
                  Audio language
                </label>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="chip"
                    data-active={dubIndex === 0}
                    onClick={() => setDubIndex(0)}
                  >
                    Original
                  </button>
                  {data.dubs.map((d, i) => (
                    <button
                      key={d.subject_id + i}
                      type="button"
                      className="chip"
                      data-active={dubIndex === i + 1}
                      onClick={() => setDubIndex(i + 1)}
                    >
                      {d.label || d.language}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* season / episode selectors for series */}
        {isSeries && data.seasons.length > 0 && (
          <div className="mt-8 grid gap-4 rounded-2xl border border-line bg-panel p-5 lg:grid-cols-[220px_1fr]">
            <div>
              <label className="mb-1.5 block text-[12px] font-medium uppercase tracking-wide text-fog">
                Season
              </label>
              <div className="flex flex-wrap gap-2 lg:flex-col">
                {data.seasons.map((s) => (
                  <button
                    key={s.number}
                    type="button"
                    className="chip"
                    data-active={season === s.number}
                    onClick={() => {
                      setSeason(s.number);
                      setEpisode(s.episodes[0]?.number ?? 0);
                    }}
                  >
                    Season {s.number}
                    <span className="text-[11px] opacity-70">
                      ({s.episodes.length})
                    </span>
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="mb-1.5 block text-[12px] font-medium uppercase tracking-wide text-fog">
                Episode
              </label>
              <div className="shelf-row">
                {(data.seasons.find((s) => s.number === season)?.episodes ?? []).map(
                  (ep) => (
                    <button
                      key={ep.number}
                      type="button"
                      className="chip shrink-0"
                      data-active={episode === ep.number}
                      onClick={() => setEpisode(ep.number)}
                      title={ep.title ?? `Episode ${ep.number}`}
                    >
                      E{ep.number}
                    </button>
                  ),
                )}
              </div>
            </div>
          </div>
        )}

        {/* stream picker */}
        <div className="mt-6">
          <StreamPicker
            details={data}
            provider={provider}
            subjectId={subjectId}
            season={isSeries ? season : 0}
            episode={isSeries ? episode : 0}
          />
        </div>
      </div>
    </div>
  );
}

export default function DetailsPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-[1400px] px-4 pb-8 pt-36 sm:px-6">
          <div className="skeleton h-6 w-32 rounded" />
          <div className="mt-6 flex gap-6">
            <div className="skeleton hidden aspect-[2/3] w-56 rounded-xl md:block" />
            <div className="flex-1 space-y-3">
              <div className="skeleton h-9 w-2/3 rounded" />
              <div className="skeleton h-20 w-full rounded" />
            </div>
          </div>
        </div>
      }
    >
      <DetailsInner />
    </Suspense>
  );
}

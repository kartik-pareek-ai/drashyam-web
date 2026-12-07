"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import type { CatalogItem, MediaType, ProviderKind } from "@/lib/types";
import { homepage, search } from "@/lib/api";
import { SearchBar } from "@/components/SearchBar";
import { MovieCard, MovieCardSkeleton } from "@/components/MovieCard";
import { SearchX } from "lucide-react";

const PROVIDERS: { kind: ProviderKind; label: string }[] = [
  { kind: "moviebox", label: "MovieBox" },
  { kind: "fourkhdhub", label: "4KHDHub" },
  { kind: "dramachi", label: "Dramachi" },
];

const TYPE_FILTERS: Record<string, MediaType> = {
  movie: "movie",
  series: "series",
  anime: "series",
};

const TYPE_LABELS: Record<string, string> = {
  movie: "Movies",
  series: "TV Shows",
  anime: "Anime",
  games: "Games",
  livetv: "LiveTV",
  sports: "Sports",
  torrents: "Torrents",
  language: "Browse by Language",
};

function SearchPageInner() {
  const params = useSearchParams();
  const q = params.get("q") ?? "";
  const typeParam = params.get("type") ?? "";
  const typeFilter = TYPE_FILTERS[typeParam] ?? null;
  const browsable = typeFilter !== null;
  const [provider, setProvider] = useState<ProviderKind>("moviebox");
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exhausted, setExhausted] = useState(false);
  const requestSeq = useRef(0);

  const runSearch = useCallback(
    (query: string, prov: ProviderKind, p: number, append: boolean) => {
      const seq = ++requestSeq.current;
      if (!query.trim()) {
        if (!browsable) {
          // Invalidate any in-flight request and clear stale results.
          setItems([]);
          setPage(1);
          setExhausted(true);
          setLoading(false);
          setError(null);
          return;
        }
        setLoading(true);
        homepage("2", 1)
          .then((res) => {
            if (seq !== requestSeq.current) return;
            setItems(res.items);
            setExhausted(true);
          })
          .catch((e) => {
            if (seq === requestSeq.current)
              setError(e?.message ?? "Failed to load titles");
          })
          .finally(() => {
            if (seq === requestSeq.current) setLoading(false);
          });
        return;
      }
      setLoading(true);
      setError(null);
      search(query, prov, p)
        .then((res) => {
          if (seq !== requestSeq.current) return;
          setItems((prev) => (append ? [...prev, ...res] : res));
          setExhausted(res.length < 15);
          setPage(p);
        })
        .catch((e) => {
          if (seq === requestSeq.current) setError(e?.message ?? "Search failed");
        })
        .finally(() => {
          if (seq === requestSeq.current) setLoading(false);
        });
    },
    [],
  );

  useEffect(() => {
    setItems([]);
    setExhausted(false);
    runSearch(q, provider, 1, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, provider, browsable]);

  const visible = typeFilter
    ? items.filter((i) => i.media_type === typeFilter)
    : items;

  return (
    <div className="mx-auto max-w-[1400px] px-4 pb-8 pt-24 sm:px-6">
      <SearchBar initial={q} />

      <div className="mt-5 flex flex-wrap items-center gap-2">
        {PROVIDERS.map((p) => (
          <button
            key={p.kind}
            type="button"
            className="chip"
            data-active={provider === p.kind}
            onClick={() => setProvider(p.kind)}
          >
            {p.label}
          </button>
        ))}
        {loading && (
          <span className="ml-2 text-[12px] text-fog">Searching…</span>
        )}
      </div>

      {error && (
        <p className="mt-6 rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2.5 text-[13px] text-red-300">
          {error} <button className="underline" onClick={() => runSearch(q, provider, items.length ? page + 1 : 1, items.length > 0)}>Retry</button>
        </p>
      )}

      {typeParam && !browsable && !loading && (
        <div className="mt-16 flex flex-col items-center gap-3 text-center">
          <SearchX size={28} className="text-fog" />
          <p className="text-[15px] text-fog">
            {TYPE_LABELS[typeParam] ?? typeParam} is not available yet — check
            back soon.
          </p>
        </div>
      )}

      {!loading && !error && visible.length === 0 && (q || browsable) && !(
        typeParam && !browsable
      ) && (
        <div className="mt-16 flex flex-col items-center gap-3 text-center">
          <SearchX size={28} className="text-fog" />
          <p className="text-[15px] text-fog">
            {q
              ? `No results for “${q}” on ${provider}.`
              : `No ${TYPE_LABELS[typeParam]?.toLowerCase() ?? "titles"} found.`}
          </p>
        </div>
      )}

      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
        {loading && visible.length === 0
          ? Array.from({ length: 12 }).map((_, i) => (
              <MovieCardSkeleton key={i} />
            ))
          : visible.map((item, i) => (
              <div key={`${item.id.provider}:${item.id.value}-${i}`} className="w-full">
                <MovieCard item={item} />
              </div>
            ))}
      </div>

      {visible.length > 0 && !exhausted && q && (
        <div className="mt-8 flex justify-center">
          <button
            type="button"
            className="btn btn-ghost"
            disabled={loading}
            onClick={() => runSearch(q, provider, page + 1, true)}
          >
            {loading ? "Loading…" : "Load more"}
          </button>
        </div>
      )}
    </div>
  );
}

export default function SearchPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-[1400px] px-4 pb-8 pt-24 sm:px-6">
          <div className="skeleton h-12 w-full max-w-2xl rounded-xl" />
        </div>
      }
    >
      <SearchPageInner />
    </Suspense>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { History as HistoryIcon, Play, Trash2 } from "lucide-react";
import { clearHistory, history, posterUrl, removeHistory } from "@/lib/api";
import type { WatchHistoryItem } from "@/lib/types";
import { formatDuration, timeAgo } from "@/lib/utils";

export default function HistoryPage() {
  const [items, setItems] = useState<WatchHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(() => {
    history()
      .then(setItems)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  async function remove(item: WatchHistoryItem) {
    await removeHistory(item.provider, item.subject_id, item.season, item.episode).catch(
      () => {},
    );
    refresh();
  }

  async function clear() {
    await clearHistory().catch(() => {});
    refresh();
  }

  return (
    <div className="mx-auto max-w-[1400px] px-4 pb-8 pt-36 sm:px-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Watch history</h1>
          <p className="mt-1 text-[14px] text-fog">
            Progress is saved on the backend machine.
          </p>
        </div>
        {items.length > 0 && (
          <button type="button" className="btn btn-danger !px-3 !py-2 !text-[13px]" onClick={clear}>
            <Trash2 size={14} /> Clear all
          </button>
        )}
      </div>

      <div className="mt-6 space-y-2.5">
        {loading && (
          <>
            {[0, 1, 2].map((i) => (
              <div key={i} className="skeleton h-20 w-full rounded-xl" />
            ))}
          </>
        )}

        {!loading && items.length === 0 && (
          <div className="mt-16 flex flex-col items-center gap-3 text-center">
            <HistoryIcon size={28} className="text-fog" />
            <p className="text-[15px] text-fog">Nothing watched yet.</p>
          </div>
        )}

        {items.map((item) => {
          const pct =
            item.duration_seconds && item.duration_seconds > 0
              ? Math.min(
                  100,
                  Math.round((item.progress_seconds / item.duration_seconds) * 100),
                )
              : null;
          const href = `/details/${encodeURIComponent(item.subject_id)}?provider=${item.provider}`;
          const poster = posterUrl(item.cover_url);
          return (
            <div
              key={`${item.provider}:${item.subject_id}:${item.season}:${item.episode}`}
              className="flex items-center gap-4 rounded-xl border border-line bg-panel p-3 transition-colors hover:border-white/15"
            >
              <Link href={href} className="relative h-16 w-11 shrink-0 overflow-hidden rounded-md bg-panel-2">
                {poster ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={poster} alt="" className="h-full w-full object-cover" loading="lazy" />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-fog">
                    <Play size={14} />
                  </div>
                )}
                {pct !== null && pct > 0 && pct < 100 && (
                  <div className="absolute inset-x-0 bottom-0">
                    <div className="mini-progress !h-1">
                      <div style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                )}
              </Link>
              <div className="min-w-0 flex-1">
                <Link href={href} className="block truncate text-[14px] font-medium hover:text-flame">
                  {item.title}
                  {item.stype === 2 && item.episode > 0 && (
                    <span className="ml-2 text-[12px] font-normal text-fog">
                      S{item.season}E{item.episode}
                    </span>
                  )}
                </Link>
                <p className="mt-0.5 text-[12px] text-fog">
                  {[
                    item.release_year,
                    item.completed ? "Watched" : item.progress_seconds > 0 ? `${formatDuration(item.progress_seconds)} watched` : null,
                    timeAgo(item.timestamp),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {pct !== null && pct > 0 && pct < 100 && (
                  <div className="mini-progress mt-2 max-w-xs">
                    <div style={{ width: `${pct}%` }} />
                  </div>
                )}
              </div>
              <button
                type="button"
                className="icon-btn shrink-0"
                onClick={() => remove(item)}
                aria-label="Remove from history"
              >
                <Trash2 size={15} />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

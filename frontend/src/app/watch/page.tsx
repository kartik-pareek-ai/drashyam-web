"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { markWatched, proxyUrl, updateProgress } from "@/lib/api";
import type { SubtitleOption } from "@/lib/types";
import { VideoPlayer, type ProgressInfo } from "@/components/VideoPlayer";
import { DownloadButton } from "@/components/DownloadButton";

interface WatchParams {
  session: string;
  kind: "file" | "dash" | "hls";
  title: string;
  provider: string;
  id: string;
  season: number;
  episode: number;
  filename: string;
  label: string;
  stype: number;
  year: string;
  cover: string;
  durationSec: number | null;
  sub?: SubtitleOption;
  startPos?: number;
}

function parseDuration(raw: string | null): number | null {
  if (!raw) return null;
  // "1h 30m", "2h", "45m", "1:32:10", "92 min" — best effort
  const hm = raw.match(/(\d+)\s*h(?:ours?)?/i);
  const mm = raw.match(/(\d+)\s*m(?:in|ins)?/i);
  if (hm || mm) {
    return (hm ? parseInt(hm[1]) * 3600 : 0) + (mm ? parseInt(mm[1]) * 60 : 0);
  }
  const clock = raw.match(/(\d+):(\d{2})(?::(\d{2}))?/);
  if (clock) {
    const parts = clock.slice(1).filter(Boolean).map(Number);
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
  }
  const num = parseInt(raw, 10);
  return Number.isFinite(num) && num > 0 ? num * 60 : null;
}

function WatchInner() {
  const sp = useSearchParams();
  const p: WatchParams = useMemo(
    () => ({
      session: sp.get("session") ?? "",
      kind: (sp.get("kind") as WatchParams["kind"]) ?? "file",
      title: sp.get("title") ?? "",
      provider: sp.get("provider") ?? "moviebox",
      id: sp.get("id") ?? "",
      season: parseInt(sp.get("season") ?? "0", 10) || 0,
      episode: parseInt(sp.get("episode") ?? "0", 10) || 0,
      filename: sp.get("filename") ?? "",
      label: sp.get("label") ?? "",
      stype: parseInt(sp.get("stype") ?? "1", 10) || 1,
      year: sp.get("year") ?? "",
      cover: sp.get("cover") ?? "",
      durationSec: parseDuration(sp.get("duration")),
      sub: sp.get("sub")
        ? { name: sp.get("subname") ?? "Subtitle", url: sp.get("sub")! }
        : undefined,
    }),
    [sp],
  );

  const lastReport = useRef(0);
  const lastPos = useRef(0);
  const durationRef = useRef<number | null>(p.durationSec);

  const reportProgress = useCallback(
    (info: ProgressInfo) => {
      lastPos.current = info.currentTime;
      if (info.duration > 0) durationRef.current = Math.round(info.duration);
      const now = Date.now();
      const dur = durationRef.current;
      const completed =
        info.ended || (dur !== null && dur > 0 && info.currentTime >= dur * 0.92);
      // throttle: every 10s, or on completion
      if (!completed && now - lastReport.current < 10_000) return;
      lastReport.current = now;
      updateProgress({
        provider: p.provider,
        subject_id: p.id,
        title: p.title,
        cover_url: p.cover || null,
        stype: p.stype,
        release_year: p.year,
        season: p.season,
        episode: p.episode,
        progress_seconds: Math.floor(info.currentTime),
        duration_seconds: dur,
        completed,
      }).catch(() => {});
    },
    [p],
  );

  const onEnded = useCallback(() => {
    markWatched({
      provider: p.provider,
      subject_id: p.id,
      title: p.title,
      cover_url: p.cover || null,
      stype: p.stype,
      release_year: p.year,
      season: p.season,
      episode: p.episode,
      progress_seconds: Math.floor(lastPos.current),
      duration_seconds: durationRef.current,
      completed: true,
    }).catch(() => {});
  }, [p]);

  const subtitleProxyUrl = useCallback(
    (sub: SubtitleOption) => proxyUrl(p.session, sub.url),
    [p.session],
  );

  if (!p.session) {
    return (
      <div className="mx-auto max-w-[1400px] px-4 py-16 text-center sm:px-6">
        <p className="text-[15px] text-fog">Missing playback session.</p>
        <Link href="/search" className="btn btn-ghost mt-4">
          Back to search
        </Link>
      </div>
    );
  }

  const backHref = p.id
    ? `/details/${encodeURIComponent(p.id)}?provider=${p.provider}`
    : "/search";

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-6 sm:px-6">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Link
          href={backHref}
          className="inline-flex items-center gap-1.5 text-[13px] font-medium text-fog transition-colors hover:text-paper"
        >
          <ArrowLeft size={14} /> Details
        </Link>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-semibold tracking-tight">
            {p.title}
            {p.stype === 2 && p.episode > 0 && (
              <span className="ml-2 text-[13px] font-normal text-fog">
                S{p.season}E{p.episode}
              </span>
            )}
          </h1>
          {p.label && <p className="text-[12px] text-fog">{p.label}</p>}
        </div>
        <DownloadButton sessionId={p.session} filename={p.filename} kind={p.kind} />
      </div>

      <VideoPlayer
        sessionId={p.session}
        kind={p.kind}
        title={p.title}
        subtitles={p.sub ? [p.sub] : []}
        subtitleProxyUrl={subtitleProxyUrl}
        onProgress={reportProgress}
        onEnded={onEnded}
      />

      <p className="mt-3 text-[12px] text-fog">
        Stream expires after a few hours — if playback fails, go back and start
        again for a fresh URL.
      </p>
    </div>
  );
}

export default function WatchPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-[1200px] px-4 py-6 sm:px-6">
          <div className="skeleton aspect-video w-full rounded-xl" />
        </div>
      }
    >
      <WatchInner />
    </Suspense>
  );
}

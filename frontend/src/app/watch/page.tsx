"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, Download } from "lucide-react";
import { downloadUrl, proxyUrl } from "@/lib/api";
import { markWatched, saveProgress } from "@/lib/history";
import type { SubtitleOption } from "@/lib/types";
import { VideoPlayer, type ProgressInfo } from "@/components/VideoPlayer";

interface WatchParams {
  session: string;
  kind: "file" | "dash" | "hls";
  title: string;
  provider: string;
  id: string;
  season: number;
  episode: number;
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

  // The CDN URL travels via sessionStorage (keyed by session id), not the
  // query string — a crafted watch link can't redirect media/subtitle/
  // download traffic to an arbitrary host.
  const cdn = useMemo(() => {
    try {
      const raw = sessionStorage.getItem("drashyam-cdn");
      const parsed = raw ? JSON.parse(raw) : null;
      if (
        parsed &&
        parsed.session === p.session &&
        typeof parsed.url === "string" &&
        parsed.url.startsWith("https://")
      ) {
        return parsed.url as string;
      }
    } catch {
      /* ignore */
    }
    return "";
  }, [p.session]);

  // Once the player falls back to the API proxy, subtitles and downloads must
  // follow it — the Worker path is known-bad for this session.
  const [playerOnProxy, setPlayerOnProxy] = useState(false);
  useEffect(() => setPlayerOnProxy(false), [p.session]);
  const mediaCdn = playerOnProxy ? "" : cdn;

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
      saveProgress({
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
      });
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
    });
  }, [p]);

  const subtitleProxyUrl = useCallback(
    (sub: SubtitleOption) =>
      // Subtitle fetches are small — prefer whichever proxy the player is on.
      mediaCdn
        ? `${mediaCdn}?u=${encodeURIComponent(sub.url)}`
        : proxyUrl(p.session, sub.url),
    [p.session, mediaCdn],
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
    ? `/details/${encodeURIComponent(p.id)}?provider=${encodeURIComponent(p.provider)}&season=${p.season}&episode=${p.episode}`
    : "/search";

  return (
    <div className="mx-auto max-w-[1200px] px-4 pb-6 pt-24 sm:px-6">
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
        {p.kind !== "file" && (
          <Link className="btn btn-ghost" href={backHref}>Find a file mirror to download</Link>
        )}
        {p.kind === "file" && (
          <a
            href={
              mediaCdn
                ? `${mediaCdn}?dl=${encodeURIComponent(`${p.title}${p.stype === 2 && p.episode > 0 ? ` S${p.season}E${p.episode}` : ""}`)}`
                : downloadUrl(
                    p.session,
                    `${p.title}${p.stype === 2 && p.episode > 0 ? ` S${p.season}E${p.episode}` : ""}`,
                  )
            }
            className="btn btn-ghost inline-flex items-center gap-1.5 text-[13px]"
            download
          >
            <Download size={14} /> Download
          </a>
        )}
      </div>

      <VideoPlayer
        sessionId={p.session}
        cdnUrl={cdn || undefined}
        kind={p.kind}
        title={p.title}
        subtitles={p.sub ? [p.sub] : []}
        subtitleProxyUrl={subtitleProxyUrl}
        onCdnFallback={() => setPlayerOnProxy(true)}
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
        <div className="mx-auto max-w-[1200px] px-4 pb-6 pt-24 sm:px-6">
          <div className="skeleton aspect-video w-full rounded-xl" />
        </div>
      }
    >
      <WatchInner />
    </Suspense>
  );
}

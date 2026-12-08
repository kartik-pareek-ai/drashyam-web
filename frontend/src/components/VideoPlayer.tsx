"use client";

import { useEffect, useRef, useState } from "react";
import type { MediaPlayerClass } from "dashjs";
import type Hls from "hls.js";
import type { SubtitleOption } from "@/lib/types";
import { proxyUrl } from "@/lib/api";
import { parseSubtitles, type Cue } from "@/lib/subtitles";
import { Captions } from "lucide-react";

export interface ProgressInfo {
  currentTime: number;
  duration: number;
  ended: boolean;
}

interface VideoPlayerProps {
  sessionId: string;
  /** Absolute Worker CDN URL for the same stream — video bytes bypass the API
   *  server's bandwidth. Falls back to the API proxy on failure. */
  cdnUrl?: string;
  kind: "file" | "dash" | "hls";
  title?: string;
  subtitles?: SubtitleOption[];
  /** proxy URL for a subtitle (built from session + subtitle.url) */
  subtitleProxyUrl?: (sub: SubtitleOption) => string;
  /** fired once when playback falls back from the CDN URL to the API proxy,
   *  so the page can point subtitles/downloads at the same working path */
  onCdnFallback?: () => void;
  startPosition?: number;
  onProgress?: (info: ProgressInfo) => void;
  onEnded?: () => void;
}

export function VideoPlayer({
  sessionId,
  cdnUrl,
  kind,
  title,
  subtitles = [],
  subtitleProxyUrl,
  onCdnFallback,
  startPosition = 0,
  onProgress,
  onEnded,
}: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [subIndex, setSubIndex] = useState(0); // 0 = off
  const [cues, setCues] = useState<Cue[]>([]);
  const [activeCue, setActiveCue] = useState<Cue | null>(null);
  const dashRef = useRef<MediaPlayerClass | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  // CDN-first playback: start on the Worker URL, fall back to the API proxy
  // once per session if the CDN path fails before playback begins.
  const [useProxy, setUseProxy] = useState(false);
  const startedRef = useRef(false);
  const onProgressRef = useRef(onProgress);
  const onEndedRef = useRef(onEnded);
  const onCdnFallbackRef = useRef(onCdnFallback);
  const cuesRef = useRef<Cue[]>([]);
  onProgressRef.current = onProgress;
  onEndedRef.current = onEnded;
  onCdnFallbackRef.current = onCdnFallback;
  cuesRef.current = cues;

  const attemptCdn = !!cdnUrl && !useProxy;
  const src = attemptCdn ? cdnUrl! : proxyUrl(sessionId);

  // New stream => give the CDN path another chance.
  useEffect(() => {
    setUseProxy(false);
    startedRef.current = false;
  }, [sessionId, cdnUrl]);

  // ---- player init ----
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    setLoading(true);
    setError(null);
    startedRef.current = false;
    let cancelled = false;
    // If the CDN path never reaches playback, retry once via the API proxy.
    const goProxy = () => {
      if (cancelled || !attemptCdn || startedRef.current) return;
      onCdnFallbackRef.current?.();
      setUseProxy(true);
    };
    const watchdog = window.setTimeout(goProxy, 20_000);

    async function setup(vid: HTMLVideoElement) {
      if (kind === "dash") {
        const dashjs = await import("dashjs");
        if (cancelled) return;
        const player = dashjs.MediaPlayer().create();
        player.updateSettings({
          streaming: {
            buffer: { fastSwitchEnabled: true },
            abr: { autoSwitchBitrate: { video: true } },
          },
        });
        player.initialize(vid, src, true);
        dashRef.current = player;
        player.on(dashjs.MediaPlayer.events.ERROR, () => {
          if (cancelled) return;
          if (attemptCdn && !startedRef.current) {
            goProxy();
          } else {
            setError("Stream playback failed. Try another source.");
          }
        });
      } else if (kind === "hls") {
        if (vid.canPlayType("application/vnd.apple.mpegurl")) {
          vid.src = src;
          vid.play().catch(() => {});
        } else {
          const { default: Hls } = await import("hls.js");
          if (cancelled) return;
          if (Hls.isSupported()) {
            const hls = new Hls({ enableWorker: true });
            hls.loadSource(src);
            hls.attachMedia(vid);
            hls.on(Hls.Events.ERROR, (_e, data) => {
              if (cancelled) return;
              if (data.fatal) {
                if (attemptCdn && !startedRef.current) {
                  goProxy();
                } else {
                  setError("Stream playback failed. Try another source.");
                }
              }
            });
            hlsRef.current = hls;
          } else {
            setError("HLS playback is not supported in this browser.");
          }
        }
      } else {
        vid.src = src;
        vid.play().catch(() => {});
      }
    }

    setup(video);

    const onCanPlay = () => {
      startedRef.current = true;
      setLoading(false);
      if (startPosition > 5) {
        video.currentTime = startPosition;
      }
    };
    const onTime = () => {
      onProgressRef.current?.({
        currentTime: video.currentTime,
        duration: video.duration || 0,
        ended: false,
      });
      // subtitle cue sync
      const currentCues = cuesRef.current;
      if (currentCues.length) {
        const t = video.currentTime;
        const cue = currentCues.find((c) => t >= c.start && t < c.end) ?? null;
        setActiveCue((prev) =>
          prev && cue && prev.start === cue.start && prev.end === cue.end && prev.text === cue.text
            ? prev
            : cue,
        );
      }
    };
    const onEnded = () => {
      onProgressRef.current?.({
        currentTime: video.currentTime,
        duration: video.duration || 0,
        ended: true,
      });
      onEndedRef.current?.();
    };
    const onErr = () => {
      if (attemptCdn && !startedRef.current) {
        goProxy();
      } else {
        setError("Playback failed. The stream may have expired — go back and retry.");
      }
    };

    video.addEventListener("canplay", onCanPlay);
    video.addEventListener("timeupdate", onTime);
    video.addEventListener("ended", onEnded);
    video.addEventListener("error", onErr);

    return () => {
      cancelled = true;
      window.clearTimeout(watchdog);
      video.removeEventListener("canplay", onCanPlay);
      video.removeEventListener("timeupdate", onTime);
      video.removeEventListener("ended", onEnded);
      video.removeEventListener("error", onErr);
      dashRef.current?.reset();
      dashRef.current = null;
      hlsRef.current?.destroy();
      hlsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, kind, cdnUrl, useProxy]);

  // ---- subtitles ----
  useEffect(() => {
    setCues([]);
    setActiveCue(null);
    if (subIndex === 0 || !subtitles[subIndex - 1]) return;
    const sub = subtitles[subIndex - 1];
    const url = subtitleProxyUrl ? subtitleProxyUrl(sub) : proxyUrl(sessionId, sub.url);
    let cancelled = false;
    fetch(url)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error("subtitle fetch failed"))))
      .then((text) => {
        if (!cancelled) setCues(parseSubtitles(text));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [subIndex, subtitles, sessionId, subtitleProxyUrl]);

  return (
    <div className="player-shell relative">
      <video ref={videoRef} controls playsInline className="w-full" />

      {loading && !error && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/60">
          <div className="h-10 w-10 animate-spin rounded-full border-2 border-white/20 border-t-accent" />
        </div>
      )}
      {error && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/80 p-6 text-center">
          <p className="text-[15px] font-medium text-paper">{error}</p>
        </div>
      )}

      {/* subtitle overlay */}
      {activeCue && (
        <div className="pointer-events-none absolute inset-x-0 bottom-16 flex justify-center px-8">
          <p className="max-w-3xl whitespace-pre-line text-center text-lg font-medium leading-snug text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.95)]">
            {activeCue.text}
          </p>
        </div>
      )}

      {/* subtitle picker */}
      {subtitles.length > 0 && (
        <div className="absolute right-3 top-3 z-10">
          <div className="flex items-center gap-1 rounded-lg bg-black/60 px-2 py-1 backdrop-blur-sm">
            <Captions size={14} className="text-white/80" />
            <select
              value={subIndex}
              onChange={(e) => setSubIndex(Number(e.target.value))}
              className="bg-transparent text-[12px] font-medium text-white/90 outline-none [&>option]:bg-panel"
              aria-label="Subtitles"
            >
              <option value={0}>Off</option>
              {subtitles.map((s, i) => (
                <option key={s.url + i} value={i + 1}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {title && (
        <p className="sr-only">{title}</p>
      )}
    </div>
  );
}

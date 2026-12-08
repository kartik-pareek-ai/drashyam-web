"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Play, RefreshCw } from "lucide-react";
import type { MediaDetails, ProviderKind, Release, SubtitleOption } from "@/lib/types";
import { downloadUrl, play, streams, subtitles } from "@/lib/api";
import { formatBytes, qualityRank, resolutionLabel } from "@/lib/utils";
import { useRouter } from "next/navigation";

interface StreamPickerProps {
  details: MediaDetails;
  provider: ProviderKind;
  subjectId: string;
  season: number;
  episode: number;
}

export function StreamPicker({
  details,
  provider,
  subjectId,
  season,
  episode,
}: StreamPickerProps) {
  const router = useRouter();
  const [releases, setReleases] = useState<Release[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Release | null>(null);
  const [mirrorIndex, setMirrorIndex] = useState(provider === "fourkhdhub" ? -1 : 0);
  const [subOptions, setSubOptions] = useState<SubtitleOption[]>([]);
  const [subIndex, setSubIndex] = useState(0); // 0 = none
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  // Latest stream-request context — a slow refresh must not overwrite the
  // releases of a different subject/episode the user switched to.
  const latestParams = useRef({ subjectId, provider, season, episode });
  latestParams.current = { subjectId, provider, season, episode };
  // Generation counter: increments on every context change AND every manual
  // refresh, so an A->B->A switch can never resurrect a stale request.
  const requestSeq = useRef(0);

  const siblingIds = useMemo(
    () => details.dubs.map((d) => d.subject_id).filter(Boolean),
    [details],
  );

  // Fetch streams whenever subject/season/episode changes.
  useEffect(() => {
    let cancelled = false;
    const seq = ++requestSeq.current;
    const current = () => !cancelled && seq === requestSeq.current;
    setLoading(true);
    setError(null);
    setSelected(null);
    setMirrorIndex(provider === "fourkhdhub" ? -1 : 0);
    setStartError(null);
    setSubOptions([]);
    setSubIndex(0);
    streams(subjectId, provider, season, episode)
      .then((list) => {
        if (!current()) return;
        setReleases(list);
        if (list.length > 0) setSelected(list[0]);
      })
      .catch((e) => {
        if (current()) setError(e?.message ?? "Failed to load streams");
      })
      .finally(() => {
        if (current()) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [subjectId, provider, season, episode]);

  // Fetch subtitles when a release with a resource id is selected.
  useEffect(() => {
    setSubOptions([]);
    setSubIndex(0);
    if (!selected?.resource_id) return;
    let cancelled = false;
    subtitles(subjectId, selected.resource_id, siblingIds, season, episode)
      .then((opts) => {
        if (!cancelled) setSubOptions(opts);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selected, subjectId, siblingIds, season, episode]);

  // Unique quality options sorted by resolution desc.
  const qualityOptions = useMemo(() => {
    const seen = new Map<string, Release>();
    for (const r of releases) {
      const key = `${r.quality ?? "auto"}|${r.codec ?? ""}|${r.language ?? ""}`;
      if (!seen.has(key)) seen.set(key, r);
    }
    return [...seen.values()].sort(
      (a, b) => qualityRank(b.quality) - qualityRank(a.quality),
    );
  }, [releases]);

  function isFileMirror(m: Release["mirrors"][number]) {
    const path = m.resolver_url.split(/[?#]/, 1)[0];
    return !/\.m(?:pd|3u8)$|\/dash\//i.test(path) &&
      (m.direct_file || /\.(?:mp4|m4v|mkv|mov|avi|webm|ts)$/i.test(path));
  }
  const fileRelease = [selected, ...releases].find(r => r?.mirrors.some(isFileMirror));
  async function startWatching(download = false) {
    if (!selected || starting) return;
    const seq = requestSeq.current;
    setStarting(true);
    setStartError(null);
    try {
      const release = download ? fileRelease : selected;
      if (!release) return;
      const index = download ? release.mirrors.findIndex(isFileMirror) : mirrorIndex;
      const res = await play(release, index < 0 ? null : index, {
        subject_id: subjectId,
        season,
        episode,
        siblings: siblingIds,
        captions: !download && subIndex > 0,
      });
      if (seq !== requestSeq.current) { setStarting(false); return; }
      if (download) {
        if (res.kind !== "file") throw new Error("This server returned a playlist. Try another provider for a file download.");
        const dlName = details.title + (episode ? ` S${season}E${episode}` : "");
        // Prefer the Worker CDN URL so the download doesn't burn API
        // bandwidth — but probe it first so a dead Worker falls back to the
        // Render proxy instead of handing the user a broken link.
        let href = downloadUrl(res.session_id, dlName);
        if (res.cdn_url) {
          const cdnHref = `${res.cdn_url}?dl=${encodeURIComponent(dlName)}`;
          try {
            const probe = await fetch(cdnHref, {
              headers: { Range: "bytes=0-0" },
            });
            void probe.body?.cancel();
            if (probe.ok || probe.status === 206 || probe.status === 416) {
              href = cdnHref;
            }
          } catch {
            /* Worker unreachable — keep the proxy URL */
          }
        }
        // The probe is async — the user may have switched episode meanwhile.
        if (seq !== requestSeq.current) {
          setStarting(false);
          return;
        }
        const a = document.createElement("a");
        a.href = href;
        a.download = "";
        a.click();
        setStarting(false);
        return;
      }
      const params = new URLSearchParams({
        session: res.session_id,
        kind: res.kind,
        title: details.title,
        provider,
        id: subjectId,
        season: String(season),
        episode: String(episode),
        filename: res.filename,
        label: res.source_label,
        stype:
          details.media_type === "series" || details.seasons.length > 0 ? "2" : "1",
        year: details.year ?? "",
        cover: details.poster_url ?? "",
        duration: details.duration ?? "",
      });
      // Hand the CDN URL to the watch page via sessionStorage — keeping it
      // out of the query string means a crafted link can't point playback,
      // subtitles or downloads at an arbitrary host.
      if (res.cdn_url) {
        try {
          sessionStorage.setItem(
            "drashyam-cdn",
            JSON.stringify({ session: res.session_id, url: res.cdn_url }),
          );
        } catch {
          /* storage full/blocked — player just uses the proxy */
        }
      }
      if (subIndex > 0 && subOptions[subIndex - 1]) {
        params.set("sub", subOptions[subIndex - 1].url);
        params.set("subname", subOptions[subIndex - 1].name);
      }
      router.push(`/watch?${params.toString()}`);
    } catch (e) {
      setStartError(e instanceof Error ? e.message : "Failed to start playback");
      setStarting(false);
    }
  }

  const isSeries = season > 0 || episode > 0 || details.seasons.length > 0;

  return (
    <div className="rounded-2xl border border-line bg-panel p-5">
      <div className="flex items-center justify-between">
        <h3 className="text-[15px] font-semibold">Choose a stream</h3>
        <button
          type="button"
          onClick={() => {
            const req = { ...latestParams.current };
            const seq = ++requestSeq.current;
            const current = () => seq === requestSeq.current;
            setLoading(true);
            setError(null);
            setStartError(null);
            streams(req.subjectId, req.provider, req.season, req.episode)
              .then((list) => {
                if (!current()) return;
                setReleases(list);
                setSelected(list[0] ?? null);
                setMirrorIndex(provider === "fourkhdhub" ? -1 : 0);
              })
              .catch((e) => { if (current()) setError(e?.message ?? "Failed to refresh streams"); })
              .finally(() => {
                if (current()) setLoading(false);
              });
          }}
          className="icon-btn"
          aria-label="Refresh streams"
          disabled={loading || starting}
        >
          <RefreshCw size={15} className={loading ? "animate-spin" : ""} />
        </button>
      </div>

      {loading && (
        <div className="mt-4 space-y-2">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton h-12 w-full rounded-lg" />
          ))}
        </div>
      )}

      {!loading && error && (
        <p className="mt-4 rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2.5 text-[13px] text-red-300">
          {error}
        </p>
      )}

      {!loading && !error && releases.length === 0 && (
        <p className="mt-4 text-[13px] text-fog">
          No streams found for this{isSeries ? " episode" : " title"}. Try another
          provider or check back later.
        </p>
      )}

      {!loading && !error && releases.length > 0 && (
        <div className="mt-4 space-y-4">
          {/* quality */}
          <div>
            <label className="mb-1.5 block text-[12px] font-medium uppercase tracking-wide text-fog">
              Quality
            </label>
            <div className="flex flex-wrap gap-2">
              {qualityOptions.map((r) => {
                const active = selected === r;
                return (
                  <button
                    key={`${r.quality}-${r.codec}-${r.filename}`}
                    type="button"
                    className="chip"
                    data-active={active}
                    onClick={() => {
                      setSelected(r);
                      setMirrorIndex(provider === "fourkhdhub" ? -1 : 0);
                    }}
                  >
                    {resolutionLabel(r.quality)}
                    {r.codec ? ` · ${r.codec}` : ""}
                  </button>
                );
              })}
            </div>
          </div>

          {/* mirrors (when >1) */}
          {selected && selected.mirrors.length > 1 && (
            <div>
              <label className="mb-1.5 block text-[12px] font-medium uppercase tracking-wide text-fog">
                Server
              </label>
              <div className="flex flex-wrap gap-2">
                {provider === "fourkhdhub" && (
                  <button type="button" className="chip" data-active={mirrorIndex < 0} onClick={() => setMirrorIndex(-1)}>Auto</button>
                )}
                {selected.mirrors.map((m, i) => (
                  <button
                    key={m.label + i}
                    type="button"
                    className="chip"
                    data-active={mirrorIndex === i}
                    onClick={() => setMirrorIndex(i)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* subtitles */}
          {selected?.resource_id !== undefined && (
            <div>
              <label className="mb-1.5 block text-[12px] font-medium uppercase tracking-wide text-fog">
                Subtitles
              </label>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="chip"
                  data-active={subIndex === 0}
                  onClick={() => setSubIndex(0)}
                >
                  Off
                </button>
                {subOptions.map((s, i) => (
                  <button
                    key={s.url + i}
                    type="button"
                    className="chip"
                    data-active={subIndex === i + 1}
                    onClick={() => setSubIndex(i + 1)}
                  >
                    {s.name}
                  </button>
                ))}
                {subOptions.length === 0 && selected?.resource_id && (
                  <span className="text-[12px] text-fog">None available</span>
                )}
              </div>
            </div>
          )}

          {/* release info + start */}
          {selected && (
            <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium text-paper">
                  {selected.filename}
                </p>
                <p className="mt-0.5 text-[12px] text-fog">
                  {[
                    resolutionLabel(selected.quality),
                    selected.codec,
                    selected.language,
                    formatBytes(selected.size_bytes),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => startWatching()}
                disabled={starting}
              >
                {starting ? (
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                ) : (
                  <Play size={15} fill="currentColor" />
                )}
                {starting ? "Starting…" : "Start watching"}
              </button>
            </div>
          )}
          {fileRelease ? (
            <button type="button" className="btn btn-ghost" disabled={starting} onClick={() => startWatching(true)}>
              Download {episode ? `S${season}E${episode}` : "movie"} from file mirror
            </button>
          ) : (
            <p className="text-[12px] text-fog">No direct file listed. Try another provider to download this {episode ? "episode" : "movie"}.</p>
          )}
          {startError && (
            <p className="text-[13px] text-red-400">{startError}</p>
          )}
        </div>
      )}

      {/* language (dubs) selector is handled by parent via subject change;
          expose a hint when multiple dubs exist */}
      {details.dubs.length > 1 && (
        <p className="mt-3 flex items-center gap-1.5 text-[12px] text-fog">
          <ChevronDown size={12} />
          {details.dubs.length} audio languages available — pick one above the
          stream list.
        </p>
      )}
    </div>
  );
}

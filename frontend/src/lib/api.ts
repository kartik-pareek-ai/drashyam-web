import type {
  CatalogItem,
  DownloadJob,
  FavoriteItem,
  HomepageResponse,
  MediaDetails,
  PlayResponse,
  ProviderInfo,
  ProviderKind,
  Release,
  SubtitleOption,
  WatchHistoryItem,
} from "./types";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (body?.error) message = body.error;
    } catch {
      /* keep default */
    }
    throw new ApiError(res.status, message);
  }
  return res.json() as Promise<T>;
}

export function posterUrl(url: string | null | undefined): string {
  if (!url) return "";
  return `${API_BASE}/api/poster?url=${encodeURIComponent(url)}`;
}

export function proxyUrl(sessionId: string, upstream?: string): string {
  const base = `${API_BASE}/api/proxy/${sessionId}`;
  return upstream ? `${base}?u=${encodeURIComponent(upstream)}` : base;
}

// ---- catalog ----

export function search(
  q: string,
  provider: ProviderKind = "moviebox",
  page = 1,
): Promise<CatalogItem[]> {
  const params = new URLSearchParams({ q, provider, page: String(page) });
  return request(`/api/search?${params}`);
}

export function suggest(q: string): Promise<string[]> {
  return request(`/api/suggest?q=${encodeURIComponent(q)}`);
}

export function details(
  id: string,
  provider: ProviderKind = "moviebox",
): Promise<MediaDetails> {
  const params = new URLSearchParams({ id, provider });
  return request(`/api/details?${params}`);
}

export function homepage(tab: string, page = 1): Promise<HomepageResponse> {
  return request(`/api/homepage?tab=${encodeURIComponent(tab)}&page=${page}`);
}

export function providers(): Promise<ProviderInfo[]> {
  return request("/api/providers");
}

// ---- streams / playback ----

export function streams(
  id: string,
  provider: ProviderKind = "moviebox",
  season = 0,
  episode = 0,
): Promise<Release[]> {
  const params = new URLSearchParams({
    id,
    provider,
    season: String(season),
    episode: String(episode),
  });
  return request(`/api/streams?${params}`);
}

export function subtitles(
  subject: string,
  resource: string,
  siblings: string[] = [],
  season = 0,
  episode = 0,
): Promise<SubtitleOption[]> {
  const params = new URLSearchParams({
    subject,
    resource,
    siblings: siblings.join(","),
    season: String(season),
    episode: String(episode),
  });
  return request(`/api/subtitles?${params}`);
}

export function play(release: Release, mirrorIndex = 0): Promise<PlayResponse> {
  return request("/api/play", {
    method: "POST",
    body: JSON.stringify({ release, mirror_index: mirrorIndex }),
  });
}

// ---- history ----

export function history(): Promise<WatchHistoryItem[]> {
  return request("/api/history");
}

export interface ProgressPayload {
  provider: string;
  subject_id: string;
  title: string;
  cover_url: string | null;
  stype: number;
  release_year: string;
  season: number;
  episode: number;
  progress_seconds: number;
  duration_seconds: number | null;
  completed: boolean;
}

export function updateProgress(p: ProgressPayload): Promise<{ ok: boolean }> {
  return request("/api/history/progress", {
    method: "POST",
    body: JSON.stringify(p),
  });
}

export function markWatched(p: ProgressPayload): Promise<{ ok: boolean }> {
  return request("/api/history/watched", {
    method: "POST",
    body: JSON.stringify(p),
  });
}

export function removeHistory(
  provider: string,
  subjectId: string,
  season = 0,
  episode = 0,
): Promise<{ ok: boolean }> {
  const params = new URLSearchParams({
    provider,
    subject_id: subjectId,
    season: String(season),
    episode: String(episode),
  });
  return request(`/api/history/remove?${params}`, { method: "DELETE" });
}

export function clearHistory(): Promise<{ ok: boolean }> {
  return request("/api/history", { method: "DELETE" });
}

// ---- favorites ----

export function favorites(): Promise<FavoriteItem[]> {
  return request("/api/favorites");
}

export function toggleFavorite(f: {
  provider: string;
  subject_id: string;
  title: string;
  cover_url: string | null;
  stype: number;
  release_year: string;
}): Promise<{ favorited: boolean }> {
  return request("/api/favorites/toggle", {
    method: "POST",
    body: JSON.stringify(f),
  });
}

export function removeFavorite(f: {
  provider: string;
  subject_id: string;
  title: string;
  stype: number;
  release_year: string;
}): Promise<{ ok: boolean }> {
  const params = new URLSearchParams({
    provider: f.provider,
    subject_id: f.subject_id,
    title: f.title,
    stype: String(f.stype),
    release_year: f.release_year,
  });
  return request(`/api/favorites/remove?${params}`, { method: "DELETE" });
}

// ---- downloads ----

export function downloads(): Promise<DownloadJob[]> {
  return request("/api/downloads");
}

export function createDownload(
  sessionId: string,
  filename?: string,
): Promise<{ id: string; filename: string }> {
  return request("/api/downloads", {
    method: "POST",
    body: JSON.stringify({ session_id: sessionId, filename }),
  });
}

export function cancelDownload(id: string): Promise<{ ok: boolean }> {
  return request(`/api/downloads/${id}/cancel`, { method: "POST" });
}

export function removeDownload(id: string): Promise<{ ok: boolean }> {
  return request(`/api/downloads/${id}`, { method: "DELETE" });
}

export function downloadFileUrl(id: string): string {
  return `${API_BASE}/api/downloads/${id}/file`;
}

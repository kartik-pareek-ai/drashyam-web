import type {
  CatalogItem,
  HomepageResponse,
  MediaDetails,
  PlayResponse,
  ProviderInfo,
  ProviderKind,
  Release,
  SubtitleOption,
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
  // Poster CDNs are hotlink-open — serve the image straight from the CDN so
  // no bytes touch the API server. Absolute URLs only.
  if (/^https?:\/\//i.test(url)) return url;
  return `${API_BASE}/api/poster?url=${encodeURIComponent(url)}`;
}

export function proxyUrl(sessionId: string, upstream?: string): string {
  const base = `${API_BASE}/api/proxy/${sessionId}`;
  return upstream ? `${base}?u=${encodeURIComponent(upstream)}` : base;
}

export function downloadUrl(sessionId: string, filename: string): string {
  return `${API_BASE}/api/proxy/${sessionId}?dl=${encodeURIComponent(filename)}`;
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

export function play(
  release: Release,
  mirrorIndex: number | null = 0,
  ctx: {
    subject_id: string;
    season: number;
    episode: number;
    siblings?: string[];
    captions?: boolean;
  } = { subject_id: "", season: 0, episode: 0 },
): Promise<PlayResponse> {
  return request("/api/play", {
    method: "POST",
    body: JSON.stringify({
      release,
      mirror_index: mirrorIndex,
      subject_id: ctx.subject_id,
      season: ctx.season,
      episode: ctx.episode,
      captions: ctx.captions,
      siblings: ctx.siblings ?? [],
    }),
  });
}



// Types mirroring the DRASHYAM backend API (serde names).

export type ProviderKind =
  | "moviebox"
  | "fourkhdhub"
  | "bdix_circleftp"
  | "bdix_dhakaflix"
  | "addons"
  | "dramachi";

export interface ProviderMediaId {
  provider: ProviderKind;
  value: string;
}

export type MediaType = "movie" | "series";

export interface CatalogItem {
  id: ProviderMediaId;
  title: string;
  media_type: MediaType;
  year: string | null;
  poster_url: string | null;
  season_count: number | null;
}

export interface Episode {
  season: number;
  number: number;
  title: string | null;
  overview: string | null;
}

export interface Season {
  number: number;
  episodes: Episode[];
}

export interface AudioTrackOption {
  subject_id: string;
  language: string;
  label: string;
}

export interface MediaDetails {
  id: ProviderMediaId;
  title: string;
  media_type: MediaType;
  year: string | null;
  description: string | null;
  tagline: string | null;
  imdb_rating: string | null;
  director: string | null;
  stars: string | null;
  prints: string | null;
  audios: string | null;
  poster_url: string | null;
  duration: string | null;
  genres: string[];
  seasons: Season[];
  dubs: AudioTrackOption[];
}

export interface SourceMirror {
  label: string;
  resolver_url: string;
  headers: [string, string][];
  direct_file: boolean;
}

export interface Release {
  provider: ProviderKind;
  filename: string;
  quality: string | null;
  codec: string | null;
  language: string | null;
  size_bytes: number | null;
  season: number | null;
  episode: number | null;
  mirrors: SourceMirror[];
  resource_id: string | null;
}

export interface SubtitleOption {
  name: string;
  url: string;
}

export interface BrowseMetrics {
  trending: number | null;
  rating: number | null;
  recent_rating: number | null;
  popularity: number | null;
}

export interface HomepageResponse {
  items: CatalogItem[];
  metrics: Record<string, BrowseMetrics>;
}

export interface PlayResponse {
  session_id: string;
  kind: "file" | "dash" | "hls";
  proxy_url: string;
  source_label: string;
  filename: string;
}

export interface ProviderInfo {
  kind: ProviderKind;
  label: string;
  capabilities: {
    supports_search: boolean;
    supports_pagination: boolean;
    supports_series: boolean;
    supports_subtitles: boolean;
    supports_homepage: boolean;
  };
}

export interface WatchHistoryItem {
  provider: string;
  subject_id: string;
  title: string;
  cover_url: string | null;
  stype: number;
  release_year: string;
  season: number;
  episode: number;
  timestamp: number;
  duration_seconds: number | null;
  progress_seconds: number;
  completed: boolean;
  stream_filename: string | null;
}

export interface FavoriteItem {
  provider: string;
  subject_id: string;
  title: string;
  cover_url: string | null;
  stype: number;
  release_year: string;
  added_at: number;
}

export type DownloadStatus =
  | "queued"
  | "downloading"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled";

export interface DownloadJob {
  id: string;
  filename: string;
  downloaded: number;
  total: number | null;
  bytes_per_second: number;
  status: DownloadStatus;
  error: string | null;
  path: string | null;
}

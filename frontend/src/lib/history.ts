import type { WatchHistoryItem } from "./types";

const KEY = "drashyam:history";
const MAX_ITEMS = 200;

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

function keyOf(p: {
  provider: string;
  subject_id: string;
  season: number;
  episode: number;
}): string {
  return `${p.provider}:${p.subject_id}:${p.season}:${p.episode}`;
}

function isItem(v: unknown): v is WatchHistoryItem {
  return (
    typeof v === "object" &&
    v !== null &&
    typeof (v as WatchHistoryItem).provider === "string" &&
    typeof (v as WatchHistoryItem).subject_id === "string" &&
    typeof (v as WatchHistoryItem).timestamp === "number"
  );
}

function read(): WatchHistoryItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(isItem) : [];
  } catch {
    return [];
  }
}

function write(items: WatchHistoryItem[]): void {
  if (typeof window === "undefined") return;
  try {
    const sorted = [...items].sort((a, b) => b.timestamp - a.timestamp);
    window.localStorage.setItem(KEY, JSON.stringify(sorted.slice(0, MAX_ITEMS)));
  } catch {}
}

export function getHistory(): WatchHistoryItem[] {
  return read().sort((a, b) => b.timestamp - a.timestamp);
}

export function getProgress(
  provider: string,
  subjectId: string,
  season = 0,
  episode = 0,
): WatchHistoryItem | null {
  const key = keyOf({ provider, subject_id: subjectId, season, episode });
  return read().find((i) => keyOf(i) === key) ?? null;
}

function upsert(p: ProgressPayload, completed: boolean): void {
  const items = read();
  const key = keyOf(p);
  const idx = items.findIndex((i) => keyOf(i) === key);
  const now = Math.floor(Date.now() / 1000);
  const next: WatchHistoryItem = {
    provider: p.provider,
    subject_id: p.subject_id,
    title: p.title,
    cover_url: p.cover_url,
    stype: p.stype,
    release_year: p.release_year,
    season: p.season,
    episode: p.episode,
    timestamp: now,
    duration_seconds: p.duration_seconds ?? items[idx]?.duration_seconds ?? null,
    progress_seconds: completed
      ? (p.duration_seconds ?? items[idx]?.progress_seconds ?? p.progress_seconds)
      : Math.max(p.progress_seconds, items[idx]?.progress_seconds ?? 0),
    completed,
    stream_filename: items[idx]?.stream_filename ?? null,
  };
  if (idx >= 0) items[idx] = next;
  else items.push(next);
  write(items);
}

export function saveProgress(p: ProgressPayload): void {
  upsert(p, p.completed);
}

export function markWatched(p: ProgressPayload): void {
  upsert(p, true);
}

export function removeHistoryItem(
  provider: string,
  subjectId: string,
  season = 0,
  episode = 0,
): void {
  const key = keyOf({ provider, subject_id: subjectId, season, episode });
  write(read().filter((i) => keyOf(i) !== key));
}

export function clearHistoryLocal(): void {
  write([]);
}

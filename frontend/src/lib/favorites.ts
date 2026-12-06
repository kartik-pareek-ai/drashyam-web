import type { FavoriteItem } from "./types";

const KEY = "drashyam:favorites";
const MAX_ITEMS = 500;

function keyOf(provider: string, subjectId: string): string {
  return `${provider}:${subjectId}`;
}

function isItem(v: unknown): v is FavoriteItem {
  return (
    typeof v === "object" &&
    v !== null &&
    typeof (v as FavoriteItem).provider === "string" &&
    typeof (v as FavoriteItem).subject_id === "string"
  );
}

function read(): FavoriteItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(isItem) : [];
  } catch {
    return [];
  }
}

function write(items: FavoriteItem[]): boolean {
  if (typeof window === "undefined") return false;
  try {
    const sorted = [...items].sort((a, b) => b.added_at - a.added_at);
    window.localStorage.setItem(KEY, JSON.stringify(sorted.slice(0, MAX_ITEMS)));
    return true;
  } catch {
    return false;
  }
}

export function getFavorites(): FavoriteItem[] {
  return read().sort((a, b) => b.added_at - a.added_at);
}

export function isFavorite(provider: string, subjectId: string): boolean {
  const key = keyOf(provider, subjectId);
  return read().some((i) => keyOf(i.provider, i.subject_id) === key);
}

export function toggleFavoriteLocal(f: {
  provider: string;
  subject_id: string;
  title: string;
  cover_url: string | null;
  stype: number;
  release_year: string;
}): boolean {
  const items = read();
  const key = keyOf(f.provider, f.subject_id);
  const idx = items.findIndex((i) => keyOf(i.provider, i.subject_id) === key);
  if (idx >= 0) {
    items.splice(idx, 1);
    return !write(items);
  }
  items.push({
    provider: f.provider,
    subject_id: f.subject_id,
    title: f.title,
    cover_url: f.cover_url,
    stype: f.stype,
    release_year: f.release_year,
    added_at: Math.floor(Date.now() / 1000),
  });
  return write(items);
}

export function removeFavoriteLocal(provider: string, subjectId: string): void {
  const key = keyOf(provider, subjectId);
  write(read().filter((i) => keyOf(i.provider, i.subject_id) !== key));
}

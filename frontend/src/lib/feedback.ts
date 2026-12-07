const KEY = "drashyam:feedback";

export type Feedback = "like" | "dislike";

function keyOf(provider: string, subjectId: string): string {
  return `${provider}:${subjectId}`;
}

function read(): Record<string, Feedback> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

export function getFeedback(provider: string, subjectId: string): Feedback | null {
  return read()[keyOf(provider, subjectId)] ?? null;
}

export function toggleFeedback(
  provider: string,
  subjectId: string,
  kind: Feedback,
): Feedback | null {
  if (typeof window === "undefined") return null;
  try {
    const all = read();
    const key = keyOf(provider, subjectId);
    if (all[key] === kind) {
      delete all[key];
    } else {
      all[key] = kind;
    }
    window.localStorage.setItem(KEY, JSON.stringify(all));
    return all[key] ?? null;
  } catch {
    return null;
  }
}

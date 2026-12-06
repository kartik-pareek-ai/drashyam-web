export interface Cue {
  start: number; // seconds
  end: number;
  text: string;
}

function parseTimestamp(ts: string): number {
  const t = ts.trim().replace(",", ".");
  const parts = t.split(":");
  if (parts.length === 3) {
    return (
      parseFloat(parts[0]) * 3600 +
      parseFloat(parts[1]) * 60 +
      parseFloat(parts[2])
    );
  }
  if (parts.length === 2) {
    return parseFloat(parts[0]) * 60 + parseFloat(parts[1]);
  }
  return parseFloat(t) || 0;
}

function cleanCueText(lines: string[]): string {
  return lines
    .map((l) =>
      l
        .replace(/<[^>]+>/g, "")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .trim(),
    )
    .filter(Boolean)
    .join("\n");
}

/** Parse SRT or WebVTT content into cues. Returns [] for unsupported formats. */
export function parseSubtitles(content: string): Cue[] {
  const text = content.replace(/^\uFEFF/, "");
  const isVtt = text.startsWith("WEBVTT");
  const isSrt = /^\d+\s*$/m.test(text.slice(0, 200)) || text.includes(" --> ");
  if (!isVtt && !isSrt) return [];

  const cues: Cue[] = [];
  // Split into blocks on blank lines.
  const blocks = text.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const lines = block.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length === 0) continue;
    let i = 0;
    // Skip cue identifier / WEBVTT header / NOTE / STYLE blocks.
    if (isVtt && lines[0].startsWith("WEBVTT")) continue;
    if (lines[0].startsWith("NOTE") || lines[0].startsWith("STYLE") || lines[0].startsWith("REGION")) {
      continue;
    }
    // SRT numeric index line.
    if (/^\d+$/.test(lines[0].trim())) i = 1;
    // VTT cue settings may follow the timestamp on same line.
    const timeLine = lines[i] ?? "";
    const match = timeLine.match(/([\d:.,]+)\s*-->\s*([\d:.,]+)/);
    if (!match) continue;
    const start = parseTimestamp(match[1]);
    const end = parseTimestamp(match[2]);
    const body = cleanCueText(lines.slice(i + 1));
    if (!body) continue;
    cues.push({ start, end, text: body });
  }
  cues.sort((a, b) => a.start - b.start);
  return cues;
}

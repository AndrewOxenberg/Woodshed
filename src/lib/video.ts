// A YouTube video for an uploaded tab (plan §25.2): reading the link and the bar start times.
// Pure functions, so the server and the tests can use them too.

const ID = /^[A-Za-z0-9_-]{11}$/;

/** The video id in a YouTube link (watch, youtu.be, shorts, embed, live) or a bare id; null if none. */
export function youtubeId(text: string): string | null {
  const s = text.trim();
  if (ID.test(s)) return s;
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m|music)\./, '');
  let id: string | null = null;
  if (host === 'youtu.be') id = url.pathname.split('/')[1] ?? null;
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[0] === 'watch') id = url.searchParams.get('v');
    else if (['shorts', 'embed', 'live', 'v'].includes(parts[0])) id = parts[1] ?? null;
  }
  return id && ID.test(id) ? id : null;
}

/**
 * Bar start times in seconds, one per bar in playing order, separated by spaces, commas, semicolons
 * or new lines. Empty text: an empty list (the caller uses the tab's own timeline). Throws a
 * message fit to show when a value is not a number, is negative, or does not rise.
 */
export function parseBarTimes(text: string): number[] {
  const parts = text.split(/[\s,;]+/).filter(Boolean);
  const out: number[] = [];
  for (const [i, p] of parts.entries()) {
    const n = Number(p);
    if (!Number.isFinite(n)) throw new Error(`Bar ${i + 1}: "${p}" is not a number of seconds.`);
    if (n < 0) throw new Error(`Bar ${i + 1}: a time can't be negative.`);
    if (i > 0 && n <= out[i - 1]) throw new Error(`Bar ${i + 1} (${n} s) must start after bar ${i} (${out[i - 1]} s).`);
    out.push(n);
  }
  return out;
}

/** Is this a list of videos a song may keep (the shape of §18.1)? */
export function validVideos(value: unknown): boolean {
  return Array.isArray(value) && value.every((v) =>
    v && typeof v === 'object'
    && typeof v.videoId === 'string' && ID.test(v.videoId)
    && v.feature === null && v.tracks === null
    && Array.isArray(v.points) && v.points.every((p: unknown) => typeof p === 'number' && Number.isFinite(p) && p >= 0));
}

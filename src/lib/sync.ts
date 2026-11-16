// Tap sync: line your own recording up with the tab. Plan §20.3.
// Pure functions: taps and a reference timeline in, the start of every bar played out.

export interface Tap {
  /** Which pass through the song's bars, in playing order (repeats counted). */
  pass: number;
  /** When that pass starts in the recording, in milliseconds. */
  ms: number;
}

/**
 * A reference start time (seconds, any origin) for every pass: Songsterr's points where it has
 * them, then the tab's own bar lengths. points may be shorter or longer than the song.
 */
export function referenceTimes(durations: number[], points?: number[] | null): number[] {
  const out: number[] = [];
  let t = 0;
  for (let i = 0; i < durations.length; i++) {
    if (points && i < points.length) t = points[i];
    else if (i > 0) t = out[i - 1] + durations[i - 1];
    out.push(t);
  }
  return out;
}

/**
 * The start of every pass in the recording, in seconds. Between two taps the passes are spread
 * in proportion to the reference; before the first and after the last tap the nearest pair's
 * ratio carries on (1 with a single tap, which just lines the reference up). No taps: the
 * reference from 0. offsetMs is added to everything (the Nudge buttons).
 */
export function syncPoints(reference: number[], taps: Tap[], offsetMs = 0): number[] {
  const n = reference.length;
  const byPass = new Map<number, number>();
  for (const t of taps) if (t.pass >= 0 && t.pass < n && Number.isFinite(t.ms)) byPass.set(t.pass, t.ms / 1000);
  const anchors = [...byPass.entries()].sort((a, b) => a[0] - b[0]);
  const offset = offsetMs / 1000;
  if (!anchors.length) return reference.map((r) => r - reference[0] + offset);

  const ratio = (a: [number, number], b: [number, number]) => {
    const span = reference[b[0]] - reference[a[0]];
    const r = span > 0 ? (b[1] - a[1]) / span : 1;
    return r > 0 ? r : 1;
  };
  const first = anchors[0];
  const last = anchors[anchors.length - 1];
  const before = anchors.length > 1 ? ratio(anchors[0], anchors[1]) : 1;
  const after = anchors.length > 1 ? ratio(anchors[anchors.length - 2], last) : 1;

  const out: number[] = [];
  let k = 0;
  for (let i = 0; i < n; i++) {
    let t: number;
    if (i <= first[0]) t = first[1] + (reference[i] - reference[first[0]]) * before;
    else if (i >= last[0]) t = last[1] + (reference[i] - reference[last[0]]) * after;
    else {
      while (anchors[k + 1][0] <= i) k++;
      const a = anchors[k];
      const b = anchors[k + 1];
      t = a[1] + (reference[i] - reference[a[0]]) * ratio(a, b);
    }
    out.push(t + offset);
  }
  return out;
}

// The shared library (plan §13.3, §22): songs in Supabase, the same for every signed-in member.
// Same functions as browserStore.ts. Your own recording stays in this browser (§22.3).
import { NO_EXTRAS, type Instrument, type Recording, type SongEntry, type SongExtras } from '../api.ts';
import { accessToken, explain, supabase } from '../shared/client.ts';
import { readUpload } from './browserStore.ts';

export { getRecording, getRecordingAudio, saveRecording, saveRecordingSync, deleteRecording } from './browserStore.ts';

const BUCKET = 'songs';

interface SongRow {
  id: string;
  kind: 'songsterr' | 'file';
  title: string;
  artist: string;
  tracks: number;
  default_track: number;
  instruments: Record<Instrument, number[]>;
  format: string;
  link: string | null;
  revision_id: number | null;
  original_name: string | null;
  note: string | null;
  added_by_name: string | null;
  added_at: string;
}

const toEntry = (r: SongRow): SongEntry => ({
  id: r.id,
  kind: r.kind,
  title: r.title,
  artist: r.artist,
  tracks: r.tracks,
  defaultTrack: r.default_track,
  instruments: r.instruments,
  addedAt: r.added_at,
  format: r.format,
  link: r.link ?? undefined,
  revisionId: r.revision_id ?? undefined,
  originalName: r.original_name ?? undefined,
  note: r.note ?? undefined,
  addedBy: r.added_by_name ?? undefined,
});

const toRow = (e: SongEntry) => ({
  id: e.id,
  kind: e.kind,
  title: e.title,
  artist: e.artist,
  tracks: e.tracks,
  default_track: e.defaultTrack,
  instruments: e.instruments,
  format: e.format,
  link: e.link ?? null,
  revision_id: e.revisionId ?? null,
  original_name: e.originalName ?? null,
  note: e.note ?? null,
});

export async function listSongs(): Promise<SongEntry[]> {
  const { data, error } = await supabase().from('songs').select('*').order('added_at', { ascending: false });
  if (error) throw explain(error, 'Could not load the library.');
  return (data as SongRow[]).map(toEntry);
}

export async function getSong(id: string): Promise<SongEntry> {
  const { data, error } = await supabase().from('songs').select('*').eq('id', id).maybeSingle();
  if (error) throw explain(error, 'Could not load that tab.');
  if (!data) throw new Error('That tab is not in the library.');
  return toEntry(data as SongRow);
}

/** fresh: past every cache. extras.json can be replaced (§25.1), and files are served with max-age=3600. */
async function download(path: string, fresh = false): Promise<Blob | null> {
  const files = supabase().storage.from(BUCKET);
  const { data, error } = fresh
    ? await files.download(path, { cacheNonce: String(Date.now()) }, { cache: 'no-store' })
    : await files.download(path);
  if (error) return null;
  return data;
}

export async function getScore(id: string): Promise<Uint8Array> {
  const blob = await download(`${id}/score.gp`);
  if (!blob) throw new Error('Could not load that tab.');
  return new Uint8Array(await blob.arrayBuffer());
}

export async function getExtras(id: string): Promise<SongExtras> {
  const blob = await download(`${id}/extras.json`, true);
  if (!blob) return NO_EXTRAS;
  try {
    return { ...NO_EXTRAS, ...JSON.parse(await blob.text()) };
  } catch {
    return NO_EXTRAS;
  }
}

async function exists(id: string): Promise<SongEntry | null> {
  const { data } = await supabase().from('songs').select('*').eq('id', id).maybeSingle();
  return data ? toEntry(data as SongRow) : null;
}

/** Files first (they need the same allowance), then the row that makes the song appear. */
async function store(entry: SongEntry, score: Uint8Array, extras: SongExtras): Promise<SongEntry> {
  const files = supabase().storage.from(BUCKET);
  const put = async (name: string, body: Blob) => {
    const { error } = await files.upload(`${entry.id}/${name}`, body, { upsert: false });
    // Already there from an add that stopped halfway: the same song, so carry on.
    if (error && !/exists|duplicate/i.test(error.message)) throw explain(error, 'Could not save the tab.');
  };
  await put('score.gp', new Blob([score as BlobPart], { type: 'application/octet-stream' }));
  await put('extras.json', new Blob([JSON.stringify(extras)], { type: 'application/json' }));
  const { data, error } = await supabase().from('songs').insert(toRow(entry)).select('*').single();
  if (error) {
    const again = await exists(entry.id);
    if (again) return again; // someone added it a moment ago
    throw explain(error, 'Could not save the tab.');
  }
  return toEntry(data as SongRow);
}

export async function uploadFile(file: File): Promise<{ entry: SongEntry }> {
  const { entry, stored } = await readUpload(file);
  // Already shared: open it, and the day's allowance is not used (§13.3 duplicates).
  const there = await exists(entry.id);
  if (there) return { entry: there };
  return { entry: await store(entry, stored, NO_EXTRAS) };
}

interface ImportReply {
  entry: Omit<SongEntry, 'addedAt'>;
  gp: string;
  extras?: SongExtras;
  track: number | null;
  problems: string[];
  unknown: number;
  error?: string;
}

export async function importSongsterr(link: string) {
  // A song already in the library opens without asking Songsterr or using an add.
  const m = link.match(/-s(\d+)(?:t\d+)?(?:\/r(\d+))?\/?(?:[?#].*)?$/);
  if (m) {
    const query = supabase().from('songs').select('*').like('id', m[2] ? `songsterr-${m[1]}-r${m[2]}` : `songsterr-${m[1]}-r%`)
      .order('added_at', { ascending: false }).limit(1);
    const { data } = await query;
    if (data?.length) return { entry: toEntry(data[0] as SongRow), track: null, problems: [], unknown: 0 };
  }
  const token = await accessToken();
  if (!token) throw new Error('You are signed out. Sign in again.');
  const res = await fetch('/api/songsterr', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ link }),
  });
  const body = (await res.json().catch(() => ({}))) as Partial<ImportReply>;
  if (!res.ok || !body.entry || !body.gp) throw new Error(body.error ?? `Import failed (${res.status}).`);
  const there = await exists(body.entry.id);
  if (there) return { entry: there, track: body.track ?? null, problems: body.problems ?? [], unknown: body.unknown ?? 0 };
  const bin = atob(body.gp);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const entry = await store({ ...body.entry, addedAt: new Date().toISOString() }, bytes, { ...NO_EXTRAS, ...body.extras });
  return { entry, track: body.track ?? null, problems: body.problems ?? [], unknown: body.unknown ?? 0 };
}

/**
 * An uploaded tab's YouTube video (§25.1). Admin only: the bucket lets nobody overwrite a file, so the
 * admin removes extras.json and uploads the new one (the song plays without a video in between).
 */
export async function saveVideos(id: string, videos: Recording[]): Promise<SongExtras> {
  const extras: SongExtras = { ...(await getExtras(id)), videos };
  const files = supabase().storage.from(BUCKET);
  const path = `${id}/extras.json`;
  const removed = await files.remove([path]);
  if (removed.error) throw explain(removed.error, 'Could not change the video.');
  const { error } = await files.upload(path, new Blob([JSON.stringify(extras)], { type: 'application/json' }), { upsert: false, cacheControl: '0' });
  if (error) throw explain(error, 'Could not save the video.');
  return extras;
}

/** Admin only (the database refuses everyone else). */
export async function deleteSong(id: string): Promise<{ ok: true }> {
  const { error } = await supabase().from('songs').delete().eq('id', id);
  if (error) throw explain(error, 'Could not remove that tab.');
  await supabase().storage.from(BUCKET).remove([`${id}/score.gp`, `${id}/extras.json`]);
  return { ok: true };
}

/** "Report this tab" (§13.3 suggestion 2). */
export async function reportSong(id: string, reason: string): Promise<void> {
  const { error } = await supabase().from('reports').insert({ song_id: id, reason });
  if (error) throw explain(error, 'Could not send the report.');
}

/** Songs this account may still add in the rolling 24 hours. */
export async function addsLeft(): Promise<number> {
  const { data } = await supabase().rpc('adds_left');
  return typeof data === 'number' ? data : 0;
}
